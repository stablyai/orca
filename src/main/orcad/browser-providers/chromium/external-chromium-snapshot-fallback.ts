import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { isRecord } from '../../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import {
  Snapshot,
  type BrowserSnapshotOptions
} from '../../../../shared/rpc-contract/browser/browser-observation-params'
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
  agentBrowserEvalCommand,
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

const AgentBrowserSnapshot = lazyZodSchema(() =>
  z.object({
    refs: z
      .record(z.string(), z.object({ name: z.string().optional(), role: z.string().optional() }))
      .optional(),
    snapshot: z.union([z.string(), z.looseObject({ kind: z.string() })]).optional()
  })
)
const AgentBrowserDocIdentityEval = lazyZodSchema(() =>
  z.object({
    result: z
      .object({
        timeOrigin: z.number(),
        url: z.string()
      })
      .nullable()
  })
)

type ExternalChromiumSnapshotValue = string | { kind: string; [key: string]: unknown } | undefined
type MainFrameDoc = { id: string; loaderId: string; url: string }
type AxDocumentIdentity = { timeOrigin: number; url: string }

const EXTERNAL_DOM_FALLBACK_WORLD_NAME = 'orca-snapshot-dom-fallback'
const EXTERNAL_DOM_FALLBACK_TIMEOUT_MS = 500
const EXTERNAL_DOM_FALLBACK_CDP_BUDGET_MS = 2_000
const READ_MAIN_FRAME_DOC_IDENTITY_COMMAND = agentBrowserEvalCommand(`(() => {
  try {
    return window === window.top &&
      typeof performance?.timeOrigin === 'number' &&
      Number.isFinite(performance.timeOrigin) &&
      typeof location?.href === 'string'
      ? { timeOrigin: performance.timeOrigin, url: location.href }
      : null
  } catch {
    return null
  }
})()`)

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
  const trackDocIdentity = !skipDomFallback && !options.delta
  // Capture AX snapshot and tab metadata in one batch, bracketed by main-frame document identity
  // when fallback is eligible so same-URL reloads cannot mix old AX refs with new DOM selectors.
  const steps = trackDocIdentity
    ? await session.runSteps(
        [
          READ_MAIN_FRAME_DOC_IDENTITY_COMMAND,
          agentBrowserSnapshotArgs(options),
          ['tab'],
          READ_MAIN_FRAME_DOC_IDENTITY_COMMAND
        ],
        { bail: false }
      )
    : await session.runSteps([agentBrowserSnapshotArgs(options), ['tab']], { bail: true })
  const [beforeDocStep, snapshotStep, tabStep, afterDocStep] = trackDocIdentity
    ? steps
    : [undefined, steps[0], steps[1], undefined]
  const data = AgentBrowserSnapshot.parse(requireStepResult(snapshotStep))
  const tabs = parseAgentBrowserTabs(requireStepResult(tabStep))
  const tabInfo = describePageFromTabs(tabs)
  const agentTab = tabs.find((candidate) => candidate.tabId === page.agentPageId)

  const beforeDoc = readAxDocumentIdentity(beforeDocStep)
  const afterDoc = readAxDocumentIdentity(afterDocStep)
  const axDocIdentity = sameAxDocumentIdentity(beforeDoc, afterDoc) ? beforeDoc : null

  let probe: unknown = null
  const fallbackEligible =
    trackDocIdentity &&
    axDocIdentity !== null &&
    needsDomFallback(data.snapshot, options) &&
    Boolean(agentTab?.targetId) &&
    (beforeUrl === undefined || beforeUrl === agentTab?.url)

  if (fallbackEligible && agentTab && axDocIdentity) {
    try {
      probe = await withExternalChromiumPageCdp(
        session,
        session,
        page.agentPageId,
        async (send) => {
          const before = readMainFrameDoc(await send('Page.getFrameTree'))
          if (!before || before.url !== agentTab.url) {
            return null
          }
          return evaluateIsolatedFallback(send, before, axDocIdentity, options)
        },
        { tab: agentTab, timeoutMs: EXTERNAL_DOM_FALLBACK_CDP_BUDGET_MS }
      )
    } catch {
      // CDP connection/probe failure degrades cleanly to the captured AX snapshot.
    }
  }

  const { snapshot, domFallback } = applyExternalSnapshotProbe(data.snapshot, probe, options)
  return externalChromiumSnapshotResult(page, { ...data, snapshot, domFallback }, tabInfo)
}

function readAxDocumentIdentity(step: AgentBrowserStep | undefined): AxDocumentIdentity | null {
  if (!step?.success) {
    return null
  }
  const parsed = AgentBrowserDocIdentityEval.safeParse(step.result)
  if (!parsed.success || !parsed.data.result || !Number.isFinite(parsed.data.result.timeOrigin)) {
    return null
  }
  return parsed.data.result
}

function sameAxDocumentIdentity(
  a: AxDocumentIdentity | null,
  b: AxDocumentIdentity | null
): a is AxDocumentIdentity {
  return Boolean(a && b && a.timeOrigin === b.timeOrigin && a.url === b.url)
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
    (isRecord(snapshot) && snapshot.kind === 'full' && typeof snapshot.tree === 'string')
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
  if (isRecord(snapshot) && snapshot.kind === 'full' && typeof snapshot.tree === 'string') {
    const parsed = parseProbeResult(probe)
    const domFallback = parsed ? formatSnapshotDomFallbackText(snapshot.tree, parsed) : undefined
    return domFallback ? { snapshot, domFallback } : { snapshot }
  }
  return { snapshot }
}

export function readMainFrameDoc(raw: unknown): MainFrameDoc | null {
  if (!isRecord(raw) || !isRecord(raw.frameTree) || !isRecord(raw.frameTree.frame)) {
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
  expectedIdentity: AxDocumentIdentity,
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
      timeOrigin !== ${JSON.stringify(expectedIdentity.timeOrigin)} ||
      url !== ${JSON.stringify(expectedIdentity.url)}
    ) {
      return { matched: false }
    }
    return { matched: true, timeOrigin, url, probe: (${probeExpression}) }
  })()`
}

async function evaluateIsolatedFallback(
  send: CdpCommandSender,
  expectedDoc: MainFrameDoc,
  expectedIdentity: AxDocumentIdentity,
  options: BrowserSnapshotOptions
): Promise<unknown> {
  const world = await send('Page.createIsolatedWorld', {
    frameId: expectedDoc.id,
    worldName: EXTERNAL_DOM_FALLBACK_WORLD_NAME,
    grantUniveralAccess: false
  })
  const contextId =
    isRecord(world) && typeof world.executionContextId === 'number'
      ? world.executionContextId
      : null
  if (contextId === null) {
    return null
  }
  const evaluated = await send('Runtime.evaluate', {
    expression: buildBoundDomFallbackExpression(expectedIdentity, options),
    contextId,
    returnByValue: true,
    timeout: EXTERNAL_DOM_FALLBACK_TIMEOUT_MS
  })
  const after = readMainFrameDoc(await send('Page.getFrameTree'))
  if (!sameMainFrameDoc(expectedDoc, after)) {
    return null
  }
  if (!isRecord(evaluated) || evaluated.exceptionDetails !== undefined) {
    return null
  }
  const value = isRecord(evaluated.result) ? evaluated.result.value : null
  if (
    !isRecord(value) ||
    value.matched !== true ||
    value.timeOrigin !== expectedIdentity.timeOrigin ||
    value.url !== expectedIdentity.url
  ) {
    return null
  }
  return value.probe ?? null
}
