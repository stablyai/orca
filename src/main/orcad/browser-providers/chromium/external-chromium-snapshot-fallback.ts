import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import {
  Snapshot,
  type BrowserSnapshotOptions
} from '../../../../shared/rpc-contract/browser/browser-observation-params'
import { BrowserError } from '../../../browser/browser-error'
import { agentBrowserSnapshotArgs } from '../../../browser/agent-browser/protocol/agent-browser-snapshot-arguments'
import type { CdpCommandSender } from '../../../browser/cdp/debugger/cdp-command-sender'
import {
  applySnapshotDomFallback,
  buildSnapshotDomFallbackExpression,
  formatSnapshotDomFallbackText,
  parseProbeResult
} from '../../../browser/agent-browser/observation/agent-browser-snapshot-dom-fallback'
import {
  agentBrowserError,
  parseAgentBrowserTabs,
  type AgentBrowserStep,
  type AgentBrowserTab,
  type ExternalChromiumBrowserSession
} from './external-chromium-browser-session'
import { withExternalChromiumPageCdp } from './external-chromium-page-cdp'
import {
  externalChromiumSnapshotResult,
  type ExternalChromiumPageRecord
} from './external-chromium-tab-projection'
import { maskExternalChromiumSnapshotPasswords } from './external-chromium-password-mask'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

const AgentBrowserSnapshot = lazyZodSchema(() =>
  z.object({
    refs: z
      .record(z.string(), z.object({ name: z.string().optional(), role: z.string().optional() }))
      .optional(),
    snapshot: z.union([z.string(), z.looseObject({ kind: z.string() })]).optional()
  })
)

type ExternalChromiumSnapshotValue = string | { kind: string; [key: string]: unknown } | undefined
type MainFrameDoc = { id: string; loaderId: string; url: string }

const EXTERNAL_DOM_FALLBACK_WORLD_NAME = 'orca-snapshot-dom-fallback'
const EXTERNAL_DOM_FALLBACK_TIMEOUT_MS = 500
const EXTERNAL_DOM_FALLBACK_CDP_BUDGET_MS = 2_000
const MAX_SNAPSHOT_CAPTURE_ATTEMPTS = 2

export async function captureExternalChromiumSnapshot(args: {
  session: Pick<ExternalChromiumBrowserSession, 'run' | 'runSteps' | 'readTabs'>
  page: ExternalChromiumPageRecord
  params: Record<string, unknown>
  describePageFromTabs: (tabs: readonly AgentBrowserTab[]) => Record<string, unknown>
  beforeUrl?: string
  skipDomFallback: boolean
}): Promise<unknown> {
  const { session, page, params, describePageFromTabs, beforeUrl, skipDomFallback } = args
  const options = Snapshot.parse(params)
  const captured = await captureStableAxSnapshot(
    session,
    page,
    agentBrowserSnapshotArgs(options),
    describePageFromTabs
  )

  // Verify password refs right after AX capture, before the optional CDP fallback probe.
  const maskedSnapshot = await maskExternalChromiumSnapshotPasswords(
    session,
    captured.data.snapshot,
    captured.agentTab
  )

  let probe: unknown = null
  const urlUnchangedSinceSelect =
    captured.attempt > 0 || beforeUrl === undefined || beforeUrl === captured.agentTab.url
  const fallbackEligible =
    !skipDomFallback &&
    !options.delta &&
    needsDomFallback(maskedSnapshot, options) &&
    Boolean(captured.agentTab.targetId) &&
    urlUnchangedSinceSelect

  if (fallbackEligible) {
    try {
      probe = await withExternalChromiumPageCdp(
        session,
        session,
        page.agentPageId,
        async (send) => {
          const before = readMainFrameDoc(await send('Page.getFrameTree'))
          if (!before || before.url !== captured.agentTab.url) {
            return null
          }
          return evaluateIsolatedFallback(send, before, captured.axStartedAt, options)
        },
        { tab: captured.agentTab, timeoutMs: EXTERNAL_DOM_FALLBACK_CDP_BUDGET_MS }
      )
    } catch {
      // CDP connection/probe failure degrades cleanly to the captured AX snapshot.
    }
  }

  const { snapshot, domFallback } = applyExternalSnapshotProbe(maskedSnapshot, probe, options)
  return externalChromiumSnapshotResult(
    page,
    { ...captured.data, snapshot, domFallback },
    captured.tabInfo
  )
}

async function captureStableAxSnapshot(
  session: Pick<ExternalChromiumBrowserSession, 'runSteps'>,
  page: ExternalChromiumPageRecord,
  snapshotArgs: readonly string[],
  describePageFromTabs: (tabs: readonly AgentBrowserTab[]) => Record<string, unknown>
): Promise<{
  attempt: number
  axStartedAt: number
  data: z.infer<typeof AgentBrowserSnapshot>
  agentTab: AgentBrowserTab
  tabInfo: Record<string, unknown>
}> {
  for (let attempt = 0; attempt < MAX_SNAPSHOT_CAPTURE_ATTEMPTS; attempt += 1) {
    const axStartedAt = Date.now()
    // Bracket AX capture with lightweight daemon `tab` reads (no renderer eval) so mid-batch
    // navigations never pair old AX refs with a newer page's URL/title.
    const [beforeTabStep, snapshotStep, afterTabStep] = await session.runSteps(
      [['tab'], snapshotArgs, ['tab']],
      { bail: true }
    )
    const beforeTabs = parseAgentBrowserTabs(requireStepResult(beforeTabStep))
    const data = AgentBrowserSnapshot.parse(requireStepResult(snapshotStep))
    const afterTabs = parseAgentBrowserTabs(requireStepResult(afterTabStep))
    const beforeTab = beforeTabs.find((candidate) => candidate.tabId === page.agentPageId)
    const afterTab = afterTabs.find((candidate) => candidate.tabId === page.agentPageId)
    if (!afterTab) {
      describePageFromTabs(afterTabs)
      throw new BrowserError('browser_tab_closed', 'Browser tab is no longer available.')
    }
    if (sameCapturedTab(beforeTab, afterTab)) {
      return {
        attempt,
        axStartedAt,
        data,
        agentTab: afterTab,
        tabInfo: describePageFromTabs(afterTabs)
      }
    }
  }
  throw new BrowserError(
    'browser_error',
    'Page navigated while capturing snapshot; retry once navigation settles.'
  )
}

function sameCapturedTab(
  before: AgentBrowserTab | undefined,
  after: AgentBrowserTab | undefined
): boolean {
  return Boolean(
    before &&
    after &&
    before.tabId === after.tabId &&
    before.targetId === after.targetId &&
    before.url === after.url
  )
}

function requireStepResult(step: AgentBrowserStep | undefined): unknown {
  if (!step?.success) {
    throw agentBrowserError(step?.error)
  }
  return step.result
}

function needsDomFallback(
  snapshot: ExternalChromiumSnapshotValue,
  options: BrowserSnapshotOptions
): boolean {
  if (options.delta) {
    return false
  }
  return (
    typeof snapshot === 'string' ||
    (isPlainRecord(snapshot) && snapshot.kind === 'full' && typeof snapshot.tree === 'string')
  )
}

function applyExternalSnapshotProbe(
  snapshot: ExternalChromiumSnapshotValue,
  probe: unknown,
  options: BrowserSnapshotOptions
): { snapshot: ExternalChromiumSnapshotValue; domFallback?: string } {
  if (probe === null || options.delta) {
    return { snapshot }
  }
  if (typeof snapshot === 'string') {
    const { snapshot: enriched } = applySnapshotDomFallback(snapshot, probe, options)
    return { snapshot: typeof enriched === 'string' ? enriched : snapshot }
  }
  if (isPlainRecord(snapshot) && snapshot.kind === 'full' && typeof snapshot.tree === 'string') {
    const parsed = parseProbeResult(probe)
    const domFallback = parsed ? formatSnapshotDomFallbackText(snapshot.tree, parsed) : undefined
    return domFallback ? { snapshot, domFallback } : { snapshot }
  }
  return { snapshot }
}

export function readMainFrameDoc(raw: unknown): MainFrameDoc | null {
  if (!isPlainRecord(raw) || !isPlainRecord(raw.frameTree) || !isPlainRecord(raw.frameTree.frame)) {
    return null
  }
  const { id, loaderId, url, urlFragment } = raw.frameTree.frame
  if (typeof id !== 'string' || typeof loaderId !== 'string' || typeof url !== 'string') {
    return null
  }
  const fullUrl = typeof urlFragment === 'string' ? `${url}${urlFragment}` : url
  return { id, loaderId, url: fullUrl }
}

function sameMainFrameDoc(a: MainFrameDoc | null, b: MainFrameDoc | null): boolean {
  return Boolean(a && b && a.id === b.id && a.loaderId === b.loaderId && a.url === b.url)
}

function buildBoundDomFallbackExpression(
  axStartedAt: number,
  expectedUrl: string,
  options: BrowserSnapshotOptions
): string {
  const probeExpression = buildSnapshotDomFallbackExpression(options)
  return `(() => {
    const timeOrigin =
      typeof performance?.timeOrigin === 'number' && Number.isFinite(performance.timeOrigin)
        ? performance.timeOrigin
        : null
    const url = typeof location?.href === 'string' ? location.href : null
    if (
      timeOrigin === null ||
      timeOrigin >= ${JSON.stringify(axStartedAt)} ||
      url !== ${JSON.stringify(expectedUrl)}
    ) {
      return { matched: false }
    }
    return { matched: true, timeOrigin, url, probe: (${probeExpression}) }
  })()`
}

async function evaluateIsolatedFallback(
  send: CdpCommandSender,
  expectedDoc: MainFrameDoc,
  axStartedAt: number,
  options: BrowserSnapshotOptions
): Promise<unknown> {
  const world = await send('Page.createIsolatedWorld', {
    frameId: expectedDoc.id,
    worldName: EXTERNAL_DOM_FALLBACK_WORLD_NAME,
    grantUniveralAccess: false
  })
  const contextId =
    isPlainRecord(world) && typeof world.executionContextId === 'number'
      ? world.executionContextId
      : null
  if (contextId === null) {
    return null
  }
  const evaluated = await send('Runtime.evaluate', {
    expression: buildBoundDomFallbackExpression(axStartedAt, expectedDoc.url, options),
    contextId,
    returnByValue: true,
    timeout: EXTERNAL_DOM_FALLBACK_TIMEOUT_MS
  })
  const after = readMainFrameDoc(await send('Page.getFrameTree'))
  if (!sameMainFrameDoc(expectedDoc, after)) {
    return null
  }
  if (!isPlainRecord(evaluated) || evaluated.exceptionDetails !== undefined) {
    return null
  }
  const value = isPlainRecord(evaluated.result) ? evaluated.result.value : null
  if (
    !isPlainRecord(value) ||
    value.matched !== true ||
    typeof value.timeOrigin !== 'number' ||
    !Number.isFinite(value.timeOrigin) ||
    value.timeOrigin >= axStartedAt ||
    value.url !== expectedDoc.url
  ) {
    return null
  }
  return value.probe ?? null
}
