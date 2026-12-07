import type { useRemoteBrowserPageNavigation } from './use-remote-browser-page-navigation'
import type {
  BrowserBackResult,
  BrowserGotoResult,
  BrowserReloadResult,
  BrowserTabInfo
} from '../../../../../shared/browser/runtime/runtime-browser-contracts'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { redactKagiSessionToken } from '../../../../../shared/browser/navigation/browser-url'
import { deferBrowserPageNavigation } from '../navigate/browser-page-deferred-navigation'
import {
  clearRemoteBrowserPendingInitialOpen,
  writeRemoteBrowserLocalLoading
} from './remote-browser-initial-open'
import { isRemoteBrowserPageMissingError } from './remote-browser-stream-errors'

type RemoteBrowserNavigationCommandOptions = Pick<
  Parameters<typeof useRemoteBrowserPageNavigation>[0],
  | 'browserTab'
  | 'stagedPage'
  | 'lifecycle'
  | 'runtimeWorktree'
  | 'runtimeTarget'
  | 'createRemoteOperationToken'
  | 'isCurrentRemoteOperationToken'
  | 'closeMissingRemotePage'
  | 'onUpdatePageState'
  | 'setPaneNotice'
  | 'setPaneBusy'
> & {
  navigationSequence: { current: number }
  applyRemoteTabMetadata: (tab: Pick<BrowserTabInfo, 'url' | 'title'>) => void
}

export async function runRemoteBrowserNavigationCommand(
  {
    browserTab,
    stagedPage,
    lifecycle,
    runtimeWorktree,
    runtimeTarget,
    createRemoteOperationToken,
    isCurrentRemoteOperationToken,
    closeMissingRemotePage,
    onUpdatePageState,
    setPaneNotice,
    setPaneBusy,
    navigationSequence,
    applyRemoteTabMetadata
  }: RemoteBrowserNavigationCommandOptions,
  method: 'browser.goto' | 'browser.back' | 'browser.forward' | 'browser.reload',
  url?: string,
  ignoreCache?: boolean
): Promise<void> {
  const target = runtimeTarget()
  if (!target) {
    return
  }
  if (stagedPage) {
    // No staged host page exists yet: park goto until adoption; history/reload cannot replay against an uncreated page.
    if (method === 'browser.goto' && url) {
      clearRemoteBrowserPendingInitialOpen(browserTab.id)
      deferBrowserPageNavigation(browserTab.id, url)
      onUpdatePageState(browserTab.id, { loading: true, loadError: null })
    }
    return
  }
  const operationToken = createRemoteOperationToken()
  if (!operationToken || !isCurrentRemoteOperationToken(operationToken)) {
    return
  }
  // A reload re-requests the opening page; any other command replaces it.
  if (method !== 'browser.reload') {
    clearRemoteBrowserPendingInitialOpen(browserTab.id)
  }
  const sequence = ++navigationSequence.current
  lifecycle.session.invalidateTabInfoReads()
  let pageId: string | null = null
  const ownsAction = (): boolean =>
    sequence === navigationSequence.current &&
    isCurrentRemoteOperationToken({ ...operationToken, remotePageId: pageId })
  const setLocalLoading = (loading: boolean): void =>
    writeRemoteBrowserLocalLoading(browserTab.id, () =>
      lifecycle.session.setPageLoading(operationToken, loading, onUpdatePageState)
    )
  const reportFailure = (error: unknown): void => {
    if (!ownsAction()) {
      return
    }
    if (isRemoteBrowserPageMissingError(error)) {
      closeMissingRemotePage(pageId)
      return
    }
    const message = error instanceof Error ? error.message : 'Remote browser command failed.'
    setPaneNotice({ kind: 'consequence', text: message })
    // Why: goto results carry no load error, but the rejection keeps Electron's "ERR_NAME (-code)" text.
    const netError = /\b(ERR_[A-Z0-9_]+) \((-\d+)\)/.exec(message)
    onUpdatePageState(browserTab.id, {
      loading: false,
      // Why: validatedUrl is persisted, so redact the Kagi session token like the main-process failure path does.
      loadError: {
        code: netError ? Number(netError[2]) : 0,
        description: netError ? netError[1] : message,
        validatedUrl: redactKagiSessionToken(url ?? browserTab.url)
      }
    })
  }
  setPaneBusy(true)
  setPaneNotice(null)
  // A standing failure stays visible until the native outcome is observed.
  setLocalLoading(true)
  try {
    pageId = await lifecycle.session.resolveNavigationPage(operationToken)
    if (!pageId || !ownsAction()) {
      return
    }
    const pageToken = { ...operationToken, remotePageId: pageId }
    const params =
      method === 'browser.goto'
        ? { worktree: runtimeWorktree, page: pageId, url: url ?? 'about:blank' }
        : // Older hosts drop ignoreCache and reload normally, as both chords did before.
          { worktree: runtimeWorktree, page: pageId, ...(ignoreCache ? { ignoreCache } : {}) }
    let commandError: unknown
    let result: BrowserGotoResult | BrowserBackResult | BrowserReloadResult | undefined
    try {
      result = await callRuntimeRpc<BrowserGotoResult | BrowserBackResult | BrowserReloadResult>(
        target,
        method,
        params,
        { timeoutMs: 30_000, suppressFeatureInteraction: true }
      )
    } catch (error) {
      if (isRemoteBrowserPageMissingError(error)) {
        throw error
      }
      commandError = error
    }
    if (!ownsAction()) {
      return
    }
    await lifecycle.session.refreshTabInfo(pageToken, {
      onApplied: (tab) => {
        if (!ownsAction() || !commandError || tab.loadError) {
          return
        }
        if (tab.loadError === undefined) {
          reportFailure(commandError)
        } else {
          setPaneNotice({
            kind: 'consequence',
            text:
              commandError instanceof Error
                ? commandError.message
                : 'Remote browser command failed.'
          })
        }
      },
      onError: (error) => {
        if (!ownsAction()) {
          return
        }
        if (isRemoteBrowserPageMissingError(error)) {
          reportFailure(error)
        } else if (result) {
          if (!result.url.startsWith('chrome-error:')) {
            applyRemoteTabMetadata(result)
          }
        } else {
          reportFailure(commandError ?? error)
        }
      }
    })
  } catch (error) {
    reportFailure(error)
  } finally {
    if (ownsAction()) {
      setLocalLoading(false)
      setPaneBusy(false)
    }
  }
}
