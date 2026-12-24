import { app } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import type { CommitMessageAgentEnvironmentResolvers } from '../../text-generation/execution/commit-message-agent-environment'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'
import { readMainJiraOAuthConfig } from '../../jira/oauth-environment'

export const JIRA_IPC_CHANNELS = [
  'jira:connect',
  'jira:disconnect',
  'jira:oauthStart',
  'jira:oauthCancel',
  'jira:oauthFinish',
  'jira:oauthDisconnect',
  'jira:selectSite',
  'jira:status',
  'jira:readStatus',
  'jira:testConnection',
  'jira:searchIssues',
  'jira:cancelSearchIssues',
  'jira:listIssues',
  'jira:getIssue',
  'jira:lookupIssueSummary',
  'jira:cancelIssueSummary',
  'jira:createIssue',
  'jira:updateIssue',
  'jira:addIssueComment',
  'jira:issueComments',
  'jira:listFavouriteFilters',
  'jira:listTransitions',
  'jira:getProjectStatusOrder',
  'jira:listProjects',
  'jira:listIssueTypes',
  'jira:listCreateFields',
  'jira:listPriorities',
  'jira:listAssignableUsers',
  'jira:listAssignableUsersForProject',
  'jira:searchUsers',
  'jira:generateIssueSummary',
  'jira:cancelGenerateIssueSummary'
] as const

// Main owns the grant when it owns the core; the backend bridge installs it otherwise.
async function installMainJiraOAuth(store: Pick<Store, 'getSettings'>): Promise<void> {
  const config = readMainJiraOAuthConfig()
  if (!config) {
    return
  }
  const [{ installDesktopJiraOAuth }, { openJiraAuthorizationUrl }] = await Promise.all([
    import('../../jira/oauth-desktop'),
    import('../../jira/oauth-open')
  ])
  const abort = new AbortController()
  const remove = await installDesktopJiraOAuth(
    app.getPath('userData'),
    config,
    () => store.getSettings().experimentalJiraOAuth,
    openJiraAuthorizationUrl,
    abort.signal
  )
  app.once('will-quit', () => {
    abort.abort()
    remove()
  })
}

export function registerLazyJiraHandlers(
  store: Pick<Store, 'getSettings'>,
  commitMessageAgentEnv?: CommitMessageAgentEnvironmentResolvers
): void {
  const oauthReady = installMainJiraOAuth(store).catch((error: unknown) => {
    console.error('[jira-oauth] could not start Jira OAuth', error)
  })
  registerLazyIpcHandleGroup(['jira:status'], async (ipc) => {
    await oauthReady
    const { getStatus } = await import('../../jira/client')
    ipc.handle('jira:status', () => getStatus())
  })
  registerLazyIpcHandleGroup(
    JIRA_IPC_CHANNELS.filter((channel) => channel !== 'jira:status'),
    async (ipc) => {
      await oauthReady
      const [{ registerJiraHandlers }, { registerJiraIssueSummaryGenerationHandlers }] =
        await Promise.all([import('./register-handlers'), import('./issue-summary-generation')])
      registerJiraHandlers(ipc)
      registerJiraIssueSummaryGenerationHandlers(store, commitMessageAgentEnv, ipc)
    }
  )
}
