import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { beginLinkOpenRequest, subscribeLinkOpenRequests } from '@/lib/links/link-open-request'
import { captureBrowserLinkReveal } from '@/lib/browser/navigation/browser-link-reveal'
import { explicitJiraBrowserOpenSignal } from '@/lib/browser/navigation/http-link-jira-routing'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-identity'
import {
  getPreferredSite,
  resolveJiraIssueUrl
} from '@/components/new-workspace/source-search/jira-issue-url-resolution'
import { parseJiraIssueUrl } from '../../../../../shared/jira/jira-issue-url'
import { resolveJiraSourceHostId } from '../../../../../shared/jira/jira-source-host'
import { normalizeTaskSourceContext } from '../../../../../shared/work-items/task-source-context'

// Same project id Cmd-J gives an account-backed Jira source that has no repository.
const ACCOUNT_BACKED_PROJECT_ID = 'account-backed-task-source'
const PENDING_TOAST_DELAY_MS = 300
// The reveal guard reads only these fields, so it wakes on their changes, not every store write.
const REVEAL_SELECTION_KEYS = [
  'activeView',
  'activeWorktreeId',
  'activeWorkspaceExecutionHostId'
] as const

export type OpenJiraIssueLinkOptions = {
  /** Says whether this click is still the latest one. A caller that tracks its own click passes it,
   *  usually from `beginLinkOpenRequest`; otherwise this starts a link-open request. */
  isCurrentRequest?: () => boolean
  /** The click's own `canReveal`, when it has one. The guard `fallback` receives keeps it. */
  canReveal?: () => boolean
  /** Runs right after the issue opened in Tasks. */
  onOpened?: () => void
}

/** Opens a clicked Jira issue address in Tasks; when it is not a connected site's issue or the read
 *  fails, `fallback` opens it where the click would have gone anyway. A click that a newer request
 *  replaced opens nothing, neither in Tasks nor through `fallback`, and drops its loading toast.
 *  Every entry point that calls `beginLinkOpenRequest` replaces it, and so does a browser the person
 *  picks for a Jira issue address (`explicitBrowser` or a held modifier). Only the main
 *  window opens Tasks with an issue: `openTaskPage` in another window sends the main window to its
 *  Tasks list and drops the issue, so a click in another window always takes `fallback`.
 *  The read takes time, so the person can move to another workspace before `fallback` opens a browser
 *  page. `fallback` gets a reveal guard captured here, before the read, and a browser opened with it
 *  does not select the clicked workspace after that move. */
export async function openJiraIssueLinkInTasks(
  url: string,
  fallback: (canReveal: () => boolean) => void,
  options: OpenJiraIssueLinkOptions = {}
): Promise<void> {
  const isCurrentRequest = options.isCurrentRequest ?? beginLinkOpenRequest()
  const replacedByBrowser = explicitJiraBrowserOpenSignal()
  const isCurrent = (): boolean => !replacedByBrowser.aborted && isCurrentRequest()
  const reveal = captureBrowserLinkReveal(
    () => useAppStore.getState(),
    (listener) =>
      subscribeAppStoreKeys(REVEAL_SELECTION_KEYS, () => listener(useAppStore.getState())),
    options.canReveal
  )
  try {
    if (!(await openInTasks(url, isCurrent, replacedByBrowser, options.onOpened)) && isCurrent()) {
      fallback(reveal.canReveal)
    }
  } finally {
    reveal.dispose()
  }
}

async function openInTasks(
  url: string,
  isCurrentRequest: () => boolean,
  replacedByBrowser: AbortSignal,
  onOpened?: () => void
): Promise<boolean> {
  if (!isMainWindow()) {
    return false
  }
  const parsed = parseJiraIssueUrl(url)
  if (!parsed) {
    return false
  }
  const state = useAppStore.getState()
  const sourceContext = normalizeTaskSourceContext({
    provider: 'jira',
    projectId: ACCOUNT_BACKED_PROJECT_ID,
    // The clicked link belongs to the workspace on screen, so its host owns the Jira connection.
    hostId: resolveJiraSourceHostId({ workspaceHostId: state.activeWorkspaceExecutionHostId })
  })
  if (!sourceContext) {
    return false
  }
  let pendingToastId: string | number | undefined
  const pendingTimer = setTimeout(() => {
    if (isCurrentRequest()) {
      pendingToastId = toast.loading(
        translate(
          'auto.components.sidebar.useWorktreeCardLinkedDetails.loadingIssue',
          'Loading issue...'
        )
      )
    }
  }, PENDING_TOAST_DELAY_MS)
  const dropPendingToast = (): void => {
    clearTimeout(pendingTimer)
    if (pendingToastId !== undefined) {
      toast.dismiss(pendingToastId)
      pendingToastId = undefined
    }
  }
  // A newer click does not wait for this read to end: its toast goes as soon as this click is replaced.
  const unsubscribeRequests = subscribeLinkOpenRequests(() => {
    if (!isCurrentRequest()) {
      dropPendingToast()
    }
  })
  replacedByBrowser.addEventListener('abort', dropPendingToast, { once: true })
  try {
    const resolution = await resolveJiraIssueUrl({
      parsed,
      sourceContext,
      force: false,
      store: state,
      pickSite: (matches, status) =>
        getPreferredSite(matches, null, status.selectedSiteId, status.activeSiteId)
    })
    if (resolution.kind === 'resolved' && resolution.boundSourceContext) {
      if (!isCurrentRequest()) {
        return true
      }
      useAppStore.getState().openTaskPage(
        {
          taskSource: 'jira',
          openJiraIssue: resolution.issue,
          openJiraSourceContext: resolution.boundSourceContext
        },
        { recordTasksInteraction: false }
      )
      onOpened?.()
      return true
    }
    // No connection or another site is the normal browser case; a failed read or an ambiguous account is not.
    const reason =
      resolution.kind === 'failed'
        ? resolution.errorKind
        : resolution.kind === 'choose-account'
          ? 'several-accounts'
          : 'read-failed'
    if (reason !== 'disconnected' && reason !== 'site-not-connected') {
      console.warn(
        '[jira] open issue link failed:',
        parsed.issueKey,
        reason,
        resolution.kind === 'failed' ? resolution.cause : undefined
      )
    }
    return false
  } catch (error) {
    console.warn('[jira] open issue link failed:', parsed.issueKey, error)
    return false
  } finally {
    unsubscribeRequests()
    replacedByBrowser.removeEventListener('abort', dropPendingToast)
    dropPendingToast()
  }
}
