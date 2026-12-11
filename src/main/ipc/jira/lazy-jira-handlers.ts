import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { ipcMain } from 'electron'
import type { JiraConnectionStatus } from '../../../shared/jira/jira-types'
import type { Store } from '../../persistence/loading-store/store'
import type { CommitMessageAgentEnvironmentResolvers } from '../../text-generation/execution/commit-message-agent-environment'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'

export const JIRA_IPC_CHANNELS = [
  'jira:connect',
  'jira:disconnect',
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

const JIRA_STATUS_CHANNELS = new Set<string>(['jira:status', 'jira:readStatus'])

const DISCONNECTED_JIRA_STATUS: JiraConnectionStatus = {
  connected: false,
  viewer: null,
  sites: [],
  activeSiteId: null,
  selectedSiteId: null,
  credentialProtection: null,
  supportsScopedTokens: true
}

async function hasAnyJiraCredentialFileOnDisk(): Promise<boolean> {
  const orcaDir = join(homedir(), '.orca')
  const candidates = [join(orcaDir, 'jira-sites.json'), join(orcaDir, 'jira-tokens')]
  const results = await Promise.all(
    candidates.map((path) =>
      access(path)
        .then(() => true)
        .catch(() => false)
    )
  )
  return results.some(Boolean)
}

export function registerLazyJiraHandlers(
  store: Pick<Store, 'getSettings'>,
  commitMessageAgentEnv?: CommitMessageAgentEnvironmentResolvers
): void {
  const nonStatusChannels = JIRA_IPC_CHANNELS.filter((ch) => !JIRA_STATUS_CHANNELS.has(ch))
  let handlersLoaded: Promise<void> | null = null
  const ensureJiraHandlers = (): Promise<void> =>
    (handlersLoaded ??= Promise.all([
      import('./register-handlers'),
      import('./issue-summary-generation')
    ]).then(([{ registerJiraHandlers }, { registerJiraIssueSummaryGenerationHandlers }]) => {
      for (const ch of JIRA_IPC_CHANNELS) {
        ipcMain.removeHandler(ch)
      }
      registerJiraHandlers(ipcMain)
      registerJiraIssueSummaryGenerationHandlers(store, commitMessageAgentEnv, ipcMain)
    }))

  registerLazyIpcHandleGroup(nonStatusChannels, async (ipc) => {
    const [{ registerJiraHandlers }, { registerJiraIssueSummaryGenerationHandlers }] =
      await Promise.all([import('./register-handlers'), import('./issue-summary-generation')])
    for (const ch of JIRA_STATUS_CHANNELS) {
      ipcMain.removeHandler(ch)
    }
    registerJiraHandlers(ipc)
    registerJiraIssueSummaryGenerationHandlers(store, commitMessageAgentEnv, ipc)
  })

  // Fast-path status probes on Jira-unconnected profiles without loading the Jira handler graph.
  for (const ch of JIRA_STATUS_CHANNELS) {
    ipcMain.removeHandler(ch)
    ipcMain.handle(ch, async () => {
      if (!(await hasAnyJiraCredentialFileOnDisk())) {
        return DISCONNECTED_JIRA_STATUS
      }
      await ensureJiraHandlers()
      const { getStatus } = await import('../../jira/client')
      return getStatus()
    })
  }
}
