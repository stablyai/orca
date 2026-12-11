import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import { useAppStore } from '@/store'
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

/** Opens a clicked Jira issue address in Tasks; when it is not a connected site's issue or the read
 *  fails, `fallback` opens it where the click would have gone anyway. `isCurrentRequest` says whether
 *  this click is still the latest one. A caller that already tracks its click passes it; every other
 *  entry point starts a link-open request here, so a newer click on any link surface supersedes this
 *  one. A click that a newer one replaced while the issue was being read opens nothing, neither in
 *  Tasks nor through `fallback`, as the same click would not open a browser tab either. */
export async function openJiraIssueLinkInTasks(
  url: string,
  fallback: () => void,
  isCurrentRequest?: () => boolean
): Promise<void> {
  const isCurrent = isCurrentRequest ?? beginLinkOpenRequest()
  if (!(await openInTasks(url, isCurrent)) && isCurrent()) {
    fallback()
  }
}

async function openInTasks(url: string, isCurrentRequest: () => boolean): Promise<boolean> {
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
    pendingToastId = toast.loading(
      translate(
        'auto.components.sidebar.useWorktreeCardLinkedDetails.loadingIssue',
        'Loading issue...'
      )
    )
  }, PENDING_TOAST_DELAY_MS)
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
    clearTimeout(pendingTimer)
    if (pendingToastId !== undefined) {
      toast.dismiss(pendingToastId)
    }
  }
}
