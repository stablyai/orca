import type { Dispatch, SetStateAction } from 'react'
import type { useRemoteBrowserPageNavigation } from './use-remote-browser-page-navigation'
import type {
  BrowserBackResult,
  BrowserGotoResult,
  BrowserReloadResult,
  BrowserTabInfo
} from '../../../../../shared/browser/runtime/runtime-browser-contracts'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { redactKagiSessionToken } from '../../../../../shared/browser/navigation/browser-url'
import { normalizeBrowserHistoryUrl } from '../../../../../shared/workspace-session/workspace-session-browser-history'
import { isChromiumErrorPage } from '../describe-page/browser-page-url-display'
import { deferBrowserPageNavigation } from '@/lib/browser/navigation/browser-page-deferred-navigation'
import {
  clearRemoteBrowserPendingInitialOpen,
  writeRemoteBrowserLocalLoading
} from '@/lib/browser/navigation/remote-browser-initial-open'
import { isRemoteBrowserPageMissingError } from './stream/remote-browser-stream-errors'
import { translate } from '@/i18n/i18n'

export type RemoteAddressSubmission = 'pending' | 'rejected' | null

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
  setAddressSubmission: Dispatch<SetStateAction<RemoteAddressSubmission>>
  navigationSequence: { current: number }
  applyRemoteTabMetadata: (tab: Pick<BrowserTabInfo, 'url' | 'title'>) => void
  /** Normalized URL this pane last filed in history, if any. */
  readFiledRemoteHistoryUrl: () => string | undefined
  countRemoteRevisit: (tab: Pick<BrowserTabInfo, 'url' | 'title'>) => void
}

function toHistoryUrl(url: string | undefined): string {
  return normalizeBrowserHistoryUrl(url || 'about:blank')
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
    setAddressSubmission,
    navigationSequence,
    applyRemoteTabMetadata,
    readFiledRemoteHistoryUrl,
    countRemoteRevisit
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
  // A URL-changing load is counted when its new URL is filed; only a load of the URL already filed needs counting here.
  const revisitUrl =
    method === 'browser.goto' || method === 'browser.reload'
      ? readFiledRemoteHistoryUrl()
      : undefined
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
    const message =
      error instanceof Error
        ? error.message
        : translate(
            'auto.components.browser.pane.remoteCommandFailed',
            'Remote browser command failed.'
          )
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
  setAddressSubmission(method === 'browser.goto' ? 'pending' : null)
  let rejected = false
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
      result = await callRuntimeRpc(target, method, params, {
        timeoutMs: 30_000,
        suppressFeatureInteraction: true
      })
    } catch (error) {
      if (isRemoteBrowserPageMissingError(error)) {
        throw error
      }
      rejected = true
      commandError = error
    }
    if (!ownsAction()) {
      return
    }
    const loadedResult = result && !isChromiumErrorPage(result.url) ? result : undefined
    // An aborted goto (download, 204) returns the old page, so the result must also be the requested URL.
    if (
      loadedResult &&
      revisitUrl !== undefined &&
      toHistoryUrl(loadedResult.url) === revisitUrl &&
      (method !== 'browser.goto' || toHistoryUrl(url) === revisitUrl)
    ) {
      countRemoteRevisit(loadedResult)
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
                : translate(
                    'auto.components.browser.pane.remoteCommandFailed',
                    'Remote browser command failed.'
                  )
          })
        }
      },
      onError: (error) => {
        if (!ownsAction()) {
          return
        }
        if (isRemoteBrowserPageMissingError(error)) {
          reportFailure(error)
        } else if (loadedResult) {
          applyRemoteTabMetadata(loadedResult)
        } else if (!result) {
          reportFailure(commandError ?? error)
        }
      }
    })
  } catch (error) {
    reportFailure(error)
  } finally {
    const current = ownsAction()
    // A post-input tab read can win the metadata race without answering the submitted address.
    if (sequence === navigationSequence.current && method === 'browser.goto') {
      setAddressSubmission((state) =>
        state === 'pending' && current && rejected ? 'rejected' : null
      )
    }
    if (current) {
      setLocalLoading(false)
      setPaneBusy(false)
    }
  }
}
