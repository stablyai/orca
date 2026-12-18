import { restartStoppedAttach } from '../host-guest/lifecycle/browser-page-deferred-attach'
import { issueBrowserGuestNavigation } from '../host-guest/metadata/browser-guest-metadata-cache'
import { queueKagiPrivateInitialNavigation } from '@/lib/kagi-private-initial-navigation'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { getConnectionId } from '@/lib/workspace/ownership/connection-context'
import { toWorktreeRelativePath } from '../../../../../shared/terminal/links/terminal-links'
import { useAppStore } from '@/store/index'
import { worktreeHostFoldsUnicodeSpellings } from '@/runtime/hosts/platform/worktree-host-folds-unicode-spellings'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import {
  normalizeBrowserNavigationUrl,
  redactKagiSessionToken
} from '../../../../../shared/browser/navigation/browser-url'
import type { BrowserLoadError } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import '../../../../../shared/orca-profiles/constants'
import { ORCA_BROWSER_BLANK_URL } from '../../../../../shared/browser/browser-blank-page'
import { BROWSER_GUEST_RECOVERY_ERROR_CODE } from '../host-guest/recovery/browser-page-guest-recovery'
import {
  getBrowserDisplayTitle,
  getNotebookPathFromBrowserUrl,
  toDisplayUrl
} from '../describe-page/browser-page-url-display'
import type {
  BrowserPageRecoveryNavigationValidation,
  BrowserPageUrlSetter,
  BrowserTabPageState
} from '../describe-page/browser-page-types'
import type { MutableRefObject } from 'react'
import { statUserOpenedPath } from '@/lib/files/access/user-opened-local-path'
import { requireRuntimeTargetForFileOwner } from '@/lib/files/access/file-owner-runtime-target'

export type NavigateBrowserPageToUrlArgs = {
  url: string
  browserTabId: string
  worktreeId: string
  activeLoadFailureRef: MutableRefObject<BrowserLoadError | null>
  lastKnownWebviewUrlRef: MutableRefObject<string | null>
  recoveryNavigationValidationRef: MutableRefObject<BrowserPageRecoveryNavigationValidation | null>
  webviewRef: MutableRefObject<Electron.WebviewTag | null>
  onSetUrlRef: MutableRefObject<BrowserPageUrlSetter>
  onUpdatePageStateRef: MutableRefObject<(tabId: string, updates: BrowserTabPageState) => void>
  setAddressBarValue: (value: string) => void
  setResourceNotice: (notice: string | null) => void
  focusWebviewNow: () => boolean
}

export function navigateBrowserPageToUrl({
  url,
  browserTabId,
  worktreeId,
  activeLoadFailureRef,
  lastKnownWebviewUrlRef,
  recoveryNavigationValidationRef,
  webviewRef,
  onSetUrlRef,
  onUpdatePageStateRef,
  setAddressBarValue,
  setResourceNotice,
  focusWebviewNow
}: NavigateBrowserPageToUrlArgs): void {
  const navigateBrowserUrl = (targetUrl: string): void => {
    const browserModelUrl = redactKagiSessionToken(targetUrl)
    const normalizedBrowserModelUrl =
      normalizeBrowserNavigationUrl(browserModelUrl) ?? browserModelUrl
    const recoveryLoadError =
      activeLoadFailureRef.current?.code === BROWSER_GUEST_RECOVERY_ERROR_CODE
        ? activeLoadFailureRef.current
        : null
    setAddressBarValue(toDisplayUrl(browserModelUrl))
    onSetUrlRef.current(browserTabId, browserModelUrl)
    onUpdatePageStateRef.current(browserTabId, {
      loading: true,
      loadError: recoveryLoadError,
      title: getBrowserDisplayTitle(browserModelUrl, browserModelUrl)
    })
    setResourceNotice(null)

    const webview = webviewRef.current
    if (!webview) {
      return
    }
    lastKnownWebviewUrlRef.current = normalizedBrowserModelUrl
    recoveryNavigationValidationRef.current = recoveryLoadError
      ? { committed: false, started: false, targetUrl: normalizedBrowserModelUrl }
      : null
    if (webview.dataset.orcaAttachWaiting) {
      queueKagiPrivateInitialNavigation(
        browserTabId,
        targetUrl,
        webview.getAttribute('partition') ?? ''
      )
      if (!restartStoppedAttach(webview, normalizedBrowserModelUrl)) {
        webview.dataset.orcaAttachRequestedUrl = normalizedBrowserModelUrl
      }
    }
    issueBrowserGuestNavigation(webview, () => {
      webview.src = targetUrl
    })
    if (targetUrl !== ORCA_BROWSER_BLANK_URL) {
      focusWebviewNow()
    }
  }

  const notebookPath = getNotebookPathFromBrowserUrl(url)
  if (notebookPath) {
    void (async () => {
      const store = useAppStore.getState()
      const connectionId = getConnectionId(worktreeId)
      if (connectionId !== null) {
        navigateBrowserUrl(url)
        return
      }

      try {
        // Why getKnownWorktreeById: folder and floating workspaces are absent from allWorktrees().
        const activeWorktree = store.getKnownWorktreeById(worktreeId)
        const fileContext: RuntimeFileOperationArgs = {
          target: requireRuntimeTargetForFileOwner(store, worktreeId, undefined),
          worktreeId,
          worktreePath: activeWorktree?.path,
          connectionId: undefined
        }
        const stat = await statUserOpenedPath(fileContext, notebookPath)
        if (stat.isDirectory) {
          navigateBrowserUrl(url)
          return
        }

        let relativePath = notebookPath
        // Why: a project link out of the project keeps its absolute path, so it reads as user-named.
        if (activeWorktree?.path && !stat.escapesWorktree) {
          relativePath =
            toWorktreeRelativePath(notebookPath, activeWorktree.path, {
              foldUnicode: worktreeHostFoldsUnicodeSpellings(worktreeId, activeWorktree.path)
            }) ?? notebookPath
        }

        // Why: file:// notebooks in the browser are otherwise rendered as raw JSON by Chromium.
        store.setActiveTabType('editor', worktreeId)
        store.openFile(
          {
            filePath: notebookPath,
            relativePath,
            worktreeId,
            language: detectLanguage(notebookPath),
            mode: 'edit'
          },
          { preview: false, targetGroupId: store.ensureWorktreeRootGroup(worktreeId) }
        )
      } catch {
        navigateBrowserUrl(url)
      }
    })()
    return
  }

  navigateBrowserUrl(url)
}
