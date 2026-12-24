import { getDesktopJiraOAuth } from '../../jira/oauth-desktop'
import { finishJiraOAuth, startJiraOAuth } from '../../jira/oauth-connection'
import { taskProviderFailure } from '../../../shared/work-items/task-provider-failure'
import { JiraIssueListFiltersParam } from '../../../shared/rpc-contract/jira/jira-quick-filter-params'
import { JiraFavouriteFilterParams } from '../../../shared/rpc-contract/jira/jira-favourite-filter-params'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { JiraMediaFormat } from '../../../shared/jira/jira-attachment-image'
import { connect, disconnect, getStatus, selectSite, testConnection } from '../../jira/client'
import { listFavouriteFilters } from '../../jira/favourite-filters'
import { _resetPreflightCache } from '../../preflight/agent-detection'
import { JiraCancellableRequests } from './cancellable-requests'
import { registerJiraUserSearchHandlers } from './user-search'
import { registerJiraProjectMetadataHandlers } from './project-metadata'
import {
  clampJiraIssueLimit,
  normalizeJiraIssueUpdate,
  normalizeJiraSiteId,
  normalizeJiraSiteSelection
} from './ipc-params'
import { addIssueComment, createIssue, updateIssue } from '../../jira/jira-issue-mutations'
import { getIssue, getIssueSummary } from '../../jira/jira-issue-read'
import { getIssueComments } from '../../jira/jira-issue-comments'
import { getProjectStatusOrder, listTransitions } from '../../jira/jira-transition-queries'
import { listIssues, searchIssues } from '../../jira/jira-issue-search'
import type {
  JiraConnectArgs,
  JiraCreateIssueArgs,
  JiraIssueFilter,
  JiraIssueListFilters,
  JiraIssueUpdate,
  JiraSiteSelection
} from '../../../shared/jira/jira-types'

const VALID_FILTERS = new Set<JiraIssueFilter>(['assigned', 'reported', 'all', 'done'])
const issueSummaryRequests = new JiraCancellableRequests()
const searchRequests = new JiraCancellableRequests()

export function registerJiraHandlers(ipc: IpcHandleRegistrar): void {
  ipc.handle('jira:connect', async (_event, args: JiraConnectArgs) => {
    if (
      typeof args?.siteUrl !== 'string' ||
      typeof args?.email !== 'string' ||
      typeof args?.apiToken !== 'string'
    ) {
      return taskProviderFailure(
        'jira.credentialsRequired',
        'Site URL, email, and API token are required.'
      )
    }
    const result = await connect({
      siteUrl: args.siteUrl,
      email: args.email,
      apiToken: args.apiToken,
      authType: args.authType === 'server' ? 'server' : 'cloud'
    })
    if (result.ok) {
      _resetPreflightCache()
    }
    return result
  })

  const cancelOnDestroy = new WeakMap<Electron.WebContents, () => void>()
  ipc.handle('jira:oauthStart', ({ sender }) => {
    if (!cancelOnDestroy.has(sender)) {
      const cancel = () => getDesktopJiraOAuth()?.cancel(sender.id)
      cancelOnDestroy.set(sender, cancel)
      sender.once('destroyed', cancel)
    }
    return startJiraOAuth(sender.id)
  })
  ipc.handle('jira:oauthCancel', ({ sender }) => getDesktopJiraOAuth()?.cancel(sender.id))
  ipc.handle(
    'jira:oauthFinish',
    async ({ sender }, args?: { ticket?: unknown; siteIds?: unknown }) => {
      if (
        typeof args?.ticket !== 'string' ||
        !Array.isArray(args.siteIds) ||
        args.siteIds.length > 100 ||
        !args.siteIds.every((id): id is string => typeof id === 'string')
      ) {
        throw new Error('Invalid Jira OAuth selection.')
      }
      await finishJiraOAuth(args.ticket, args.siteIds, sender.id)
      _resetPreflightCache()
      return getStatus()
    }
  )
  ipc.handle('jira:oauthDisconnect', async (_event, args?: { siteId?: string }) => {
    const siteId = normalizeJiraSiteId(args?.siteId)
    if (siteId?.startsWith('oauth-')) {
      await disconnect(siteId, true)
      _resetPreflightCache()
    }
  })

  ipc.handle('jira:disconnect', async (_event, args?: { siteId?: string }) => {
    await disconnect(normalizeJiraSiteId(args?.siteId))
    _resetPreflightCache()
  })

  ipc.handle('jira:selectSite', async (_event, args: { siteId: JiraSiteSelection }) => {
    const siteId = normalizeJiraSiteSelection(args?.siteId)
    if (!siteId) {
      return getStatus()
    }
    return selectSite(siteId)
  })

  ipc.handle('jira:status', () => getStatus())

  ipc.handle('jira:readStatus', () => getStatus())

  ipc.handle('jira:testConnection', async (_event, args?: { siteId?: string }) => {
    return testConnection(normalizeJiraSiteId(args?.siteId))
  })

  ipc.handle(
    'jira:searchIssues',
    async (
      _event,
      args: { jql: string; limit?: number; siteId?: JiraSiteSelection; requestId?: string }
    ) => {
      if (typeof args?.jql !== 'string') {
        return []
      }
      return searchRequests.run(args.requestId, (signal) =>
        searchIssues(
          args.jql,
          clampJiraIssueLimit(args.limit),
          normalizeJiraSiteSelection(args.siteId),
          signal
        )
      )
    }
  )

  ipc.handle('jira:cancelSearchIssues', (_event, args: { requestId?: string }) => {
    searchRequests.cancel(args?.requestId)
  })

  ipc.handle(
    'jira:listIssues',
    async (
      _event,
      args?: {
        filter?: JiraIssueFilter
        limit?: number
        siteId?: JiraSiteSelection
        filters?: JiraIssueListFilters
      }
    ) => {
      const filter = VALID_FILTERS.has(args?.filter as JiraIssueFilter)
        ? (args!.filter as JiraIssueFilter)
        : undefined
      return listIssues(
        filter,
        clampJiraIssueLimit(args?.limit),
        normalizeJiraSiteSelection(args?.siteId),
        false,
        args?.filters ? JiraIssueListFiltersParam.parse(args.filters) : undefined
      )
    }
  )

  ipc.handle(
    'jira:getIssue',
    async (_event, args: { key: string; siteId?: string; mediaFormat?: JiraMediaFormat }) => {
      if (typeof args?.key !== 'string' || !args.key.trim()) {
        return null
      }
      return getIssue(
        args.key.trim(),
        normalizeJiraSiteId(args.siteId),
        false,
        args.mediaFormat === 'reference' ? 'reference' : undefined
      )
    }
  )

  ipc.handle(
    'jira:lookupIssueSummary',
    async (_event, args: { key: string; siteId: string; requestId?: string }) => {
      if (
        typeof args?.key !== 'string' ||
        !args.key.trim() ||
        typeof args?.siteId !== 'string' ||
        !args.siteId.trim()
      ) {
        return null
      }
      return issueSummaryRequests.run(args.requestId, (signal) =>
        getIssueSummary(args.key.trim(), args.siteId.trim(), signal)
      )
    }
  )

  ipc.handle('jira:cancelIssueSummary', (_event, args: { requestId?: string }) => {
    issueSummaryRequests.cancel(args?.requestId)
  })

  ipc.handle('jira:createIssue', async (_event, args: JiraCreateIssueArgs) => {
    if (typeof args?.projectId !== 'string' || !args.projectId.trim()) {
      return taskProviderFailure('jira.projectRequired', 'Project is required.')
    }
    if (typeof args?.issueTypeId !== 'string' || !args.issueTypeId.trim()) {
      return taskProviderFailure('jira.issueTypeRequired', 'Issue type is required.')
    }
    if (typeof args?.title !== 'string' || !args.title.trim()) {
      return taskProviderFailure('jira.titleRequired', 'Title is required.')
    }
    return createIssue({
      siteId: normalizeJiraSiteId(args.siteId),
      projectId: args.projectId.trim(),
      issueTypeId: args.issueTypeId.trim(),
      title: args.title.trim(),
      description: args.description?.trim() || undefined,
      customFields:
        args.customFields && typeof args.customFields === 'object' ? args.customFields : undefined,
      userFieldKeys: Array.isArray(args.userFieldKeys)
        ? args.userFieldKeys.filter((key): key is string => typeof key === 'string')
        : undefined
    })
  })

  ipc.handle(
    'jira:updateIssue',
    async (_event, args: { key: string; updates: JiraIssueUpdate; siteId?: string }) => {
      if (typeof args?.key !== 'string' || !args.key.trim()) {
        return taskProviderFailure('jira.issueKeyRequired', 'Issue key is required.')
      }
      const updates = normalizeJiraIssueUpdate(args.updates)
      if (!updates) {
        return taskProviderFailure('jira.updatesRequired', 'Updates object is required.')
      }
      return updateIssue(args.key.trim(), updates, normalizeJiraSiteId(args.siteId))
    }
  )

  ipc.handle(
    'jira:addIssueComment',
    async (_event, args: { key: string; body: string; siteId?: string }) => {
      if (typeof args?.key !== 'string' || !args.key.trim()) {
        return taskProviderFailure('jira.issueKeyRequired', 'Issue key is required.')
      }
      if (typeof args?.body !== 'string' || !args.body.trim()) {
        return taskProviderFailure('jira.commentBodyRequired', 'Comment body is required.')
      }
      return addIssueComment(args.key.trim(), args.body.trim(), normalizeJiraSiteId(args.siteId))
    }
  )

  ipc.handle(
    'jira:issueComments',
    async (
      _event,
      args: { key: string; siteId?: string; strict?: boolean; mediaFormat?: JiraMediaFormat }
    ) => {
      if (typeof args?.key !== 'string' || !args.key.trim()) {
        return []
      }
      return getIssueComments(
        args.key.trim(),
        normalizeJiraSiteId(args.siteId),
        args.strict === true,
        args.mediaFormat === 'reference' ? 'reference' : undefined
      )
    }
  )

  registerJiraProjectMetadataHandlers(normalizeJiraSiteId, ipc)

  ipc.handle('jira:listFavouriteFilters', async (_event, args: unknown) => {
    return listFavouriteFilters(JiraFavouriteFilterParams.parse(args).siteId)
  })

  registerJiraUserSearchHandlers(ipc)

  ipc.handle(
    'jira:listTransitions',
    async (_event, args: { key: string; siteId?: string; strict?: boolean }) => {
      if (typeof args?.key !== 'string' || !args.key.trim()) {
        return []
      }
      return listTransitions(
        args.key.trim(),
        normalizeJiraSiteId(args.siteId),
        args.strict === true
      )
    }
  )

  ipc.handle(
    'jira:getProjectStatusOrder',
    async (_event, args: { projectKey: string; siteId?: string }) => {
      if (typeof args?.projectKey !== 'string' || !args.projectKey.trim()) {
        return { statusIdsByColumn: [] }
      }
      return getProjectStatusOrder(args.projectKey.trim(), normalizeJiraSiteId(args.siteId))
    }
  )
}
