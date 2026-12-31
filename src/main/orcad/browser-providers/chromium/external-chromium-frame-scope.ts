import { BrowserError } from '../../../browser/browser-error'
import type { ExternalChromiumIntercepts } from './external-chromium-intercepts'
import {
  externalChromiumCommandArguments,
  normalizeExternalChromiumCommandResult
} from './external-chromium-command-arguments'
import { isPlainRecord } from '#shared/validation/plain-record'
import { resolvePassthroughFrameScopeEffect } from '../../../browser/agent-browser/observation/agent-browser-snapshot-dom-fallback'
import {
  agentBrowserOfflineChange,
  type AgentBrowserOfflineState,
  unconfirmedOfflineWrite
} from '../../../browser/agent-browser/protocol/agent-browser-offline'
import type { ExternalChromiumBrowserSession } from './external-chromium-browser-session'
import {
  updateHeldButtonsFromPassthroughExec,
  type ExternalChromiumHeldButtonsState
} from './external-chromium-mouse-input'
import { withExternalChromiumPageCdp } from './external-chromium-page-cdp'
import type { PageInputSession } from './external-chromium-page-input'
import { readMainFrameDoc } from './external-chromium-snapshot-fallback'
import { maskExternalChromiumExecSnapshotResult } from './external-chromium-password-mask'
import type { ExternalChromiumPageRecord } from './external-chromium-tab-projection'

const FRAME_LOADER_CDP_BUDGET_MS = 2_000
const DETACHED_FRAME_ERROR =
  /frameId is not found|Execution context was destroyed|Cannot find context/i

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
      { timeoutMs: FRAME_LOADER_CDP_BUDGET_MS }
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
  params: Record<string, unknown>,
  intercepts: ExternalChromiumIntercepts,
  offlineMode: AgentBrowserOfflineState,
  recordOfflineChange: (offline: AgentBrowserOfflineState) => void
): Promise<unknown> {
  const command = externalChromiumCommandArguments(method, params, offlineMode)
  if (!command) {
    throw new BrowserError(
      'browser_command_unavailable',
      `${method} is not supported by this browser provider.`
    )
  }
  const isExec = method === 'browserExec'
  // The URL guard can time out before dispatch, and snapshot masking can time out after the reply.
  let awaitingReply = false
  let firstCurrentStep = 0
  try {
    const result = await session.run(command, {
      cliArgv: isExec,
      onDispatch: () => {
        awaitingReply = true
      },
      onFreshLaunch: (step) => {
        // A fresh helper loses earlier writes in the same batch. A browser-only relaunch retains them.
        firstCurrentStep = step
      }
    })
    awaitingReply = false
    // A snapshot masking probe can launch a new helper and reset emulation.
    const offline = await agentBrowserOfflineChange(command, result, firstCurrentStep)
    if (offline !== undefined) {
      recordOfflineChange(offline)
    }
    if (isExec || method === 'browserInterceptDisable') {
      await intercepts.record(command, result, firstCurrentStep)
    }
    if (isExec) {
      updateExternalChromiumChildFrameScope(scopedPages, agentPageId, command, result)
      updateHeldButtonsFromPassthroughExec(heldButtons, command, result)
      return await maskExternalChromiumExecSnapshotResult(session, method, command, result)
    }
    if (method === 'browserConsoleLog' && isPlainRecord(result)) {
      const uncaught = await session.run(['errors']).catch(() => undefined)
      const withErrors = { ...result, ...(isPlainRecord(uncaught) ? uncaught : {}) }
      return normalizeExternalChromiumCommandResult(method, params, withErrors)
    }
    return normalizeExternalChromiumCommandResult(method, params, result)
  } catch (error) {
    if (awaitingReply && (isExec || method === 'browserInterceptDisable')) {
      await intercepts.onFailure(command, error)
    }
    if (awaitingReply && (await unconfirmedOfflineWrite(command, error))) {
      recordOfflineChange('unknown')
    }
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
