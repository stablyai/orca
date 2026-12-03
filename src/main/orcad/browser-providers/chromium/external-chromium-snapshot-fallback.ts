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
  parseProbeResult,
  resolvePassthroughFrameScopeEffect
} from '../../../browser/agent-browser/observation/agent-browser-snapshot-dom-fallback'
import {
  agentBrowserError,
  parseAgentBrowserTabs,
  type AgentBrowserStep,
  type AgentBrowserTab,
  type ExternalChromiumBrowserSession
} from './external-chromium-browser-session'
import {
  updateHeldButtonsFromPassthroughExec,
  type ExternalChromiumHeldButtonsState
} from './external-chromium-mouse-input'
import { withExternalChromiumPageCdp } from './external-chromium-page-cdp'
import type { PageInputSession } from './external-chromium-page-input'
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

type ExternalChromiumSnapshotValue = string | { kind: string; [key: string]: unknown } | undefined
type MainFrameDoc = { id: string; loaderId: string; url: string }

const EXTERNAL_DOM_FALLBACK_WORLD_NAME = 'orca-snapshot-dom-fallback'
const EXTERNAL_DOM_FALLBACK_TIMEOUT_MS = 500
const EXTERNAL_DOM_FALLBACK_CDP_BUDGET_MS = 2_000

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
  // Capture AX snapshot and tab metadata first in one batch so tabInfo stays bound to the snapshot.
  const [snapshotStep, tabStep] = await session.runSteps(
    [agentBrowserSnapshotArgs(options), ['tab']],
    { bail: true }
  )
  const data = AgentBrowserSnapshot.parse(requireStepResult(snapshotStep))
  const tabs = parseAgentBrowserTabs(requireStepResult(tabStep))
  const tabInfo = describePageFromTabs(tabs)
  const agentTab = tabs.find((candidate) => candidate.tabId === page.agentPageId)

  let probe: unknown = null
  const fallbackEligible =
    !skipDomFallback &&
    !options.delta &&
    needsDomFallback(data.snapshot, options) &&
    Boolean(agentTab?.targetId) &&
    (beforeUrl === undefined || beforeUrl === agentTab?.url)

  if (fallbackEligible && agentTab) {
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
          return evaluateIsolatedFallback(send, before, options)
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

function requireStepResult(step: AgentBrowserStep | undefined): unknown {
  if (!step?.success) {
    throw agentBrowserError(step?.error)
  }
  return step.result
}

export async function runExternalChromiumHistoryOrReload(args: {
  session: PageInputSession
  browserSession: ExternalChromiumBrowserSession
  scopedPages: Set<string>
  page: ExternalChromiumPageRecord
  method: 'browserBack' | 'browserForward' | 'browserReload'
  describePage: () => Promise<Record<string, unknown>>
}): Promise<{ url: unknown; title: unknown }> {
  const { session, browserSession, scopedPages, page, method, describePage } = args
  const action = method.slice('browser'.length).toLowerCase()
  const wasChildScoped = scopedPages.has(page.agentPageId)
  // Read main-frame loaderId before back/forward so same-document history.pushState keeps child scope intact.
  const beforeLoaderId =
    wasChildScoped && method !== 'browserReload'
      ? await readMainFrameLoaderId(browserSession, page.agentPageId)
      : null
  await session.run([action])
  if (wasChildScoped) {
    const afterLoaderId =
      method === 'browserReload'
        ? null
        : await readMainFrameLoaderId(browserSession, page.agentPageId)
    const docReplaced =
      method === 'browserReload' ||
      (beforeLoaderId !== null && afterLoaderId !== null && afterLoaderId !== beforeLoaderId)
    const frameDetached = !docReplaced && (await isScopedFrameDetached(browserSession))
    if (docReplaced || frameDetached) {
      // Reload, cross-document back/forward, or popstate teardown destroyed the child iframe; reset to main before clearing.
      await browserSession.run(['frame', 'main'])
      scopedPages.delete(page.agentPageId)
    }
  }
  const tab = await describePage()
  return { url: tab.url, title: tab.title }
}

const DETACHED_FRAME_ERROR =
  /frameId is not found|Execution context was destroyed|Cannot find context/i

async function isScopedFrameDetached(
  browserSession: ExternalChromiumBrowserSession
): Promise<boolean> {
  try {
    // Unlike `eval`, `snapshot --depth 1` targets the active frameId and fails when a popstate/navigation detached it.
    await browserSession.run(['snapshot', '--depth', '1'], { timeoutMs: 2_000 })
    return false
  } catch (error) {
    return error instanceof Error && DETACHED_FRAME_ERROR.test(error.message)
  }
}

async function readMainFrameLoaderId(
  browserSession: ExternalChromiumBrowserSession,
  agentPageId: string
): Promise<string | null> {
  try {
    return await withExternalChromiumPageCdp(
      browserSession,
      browserSession,
      agentPageId,
      async (send) => readMainFrameDoc(await send('Page.getFrameTree'))?.loaderId ?? null,
      { timeoutMs: EXTERNAL_DOM_FALLBACK_CDP_BUDGET_MS }
    )
  } catch {
    return null
  }
}

export async function runExternalChromiumCommandTrackingFrame(
  session: PageInputSession,
  scopedPages: Set<string>,
  heldButtons: ExternalChromiumHeldButtonsState,
  agentPageId: string,
  method: string,
  command: string[]
): Promise<unknown> {
  const isExec = method === 'browserExec'
  try {
    const result = await session.run(command, { cliArgv: isExec })
    if (isExec) {
      updateExternalChromiumChildFrameScope(scopedPages, agentPageId, command, result)
      updateHeldButtonsFromPassthroughExec(heldButtons, command, result)
    }
    return result
  } catch (error) {
    if (isExec) {
      updateExternalChromiumChildFrameScope(scopedPages, agentPageId, command, undefined, true)
    }
    throw error
  }
}

export function updateExternalChromiumChildFrameScope(
  scopedPages: Set<string>,
  agentPageId: string,
  command: readonly string[],
  result?: unknown,
  failed = false
): void {
  const effect = resolvePassthroughFrameScopeEffect(command, result, failed)
  if (effect === 'unchanged') {
    return
  }
  if (effect === 'main') {
    scopedPages.delete(agentPageId)
    return
  }
  scopedPages.add(agentPageId)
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

function readMainFrameDoc(raw: unknown): MainFrameDoc | null {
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

async function evaluateIsolatedFallback(
  send: CdpCommandSender,
  expectedDoc: MainFrameDoc,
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
    expression: buildSnapshotDomFallbackExpression(options),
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
  return isRecord(evaluated.result) ? (evaluated.result.value ?? null) : null
}
