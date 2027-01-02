import { commentBodyKeepingBlockIndent } from '#shared/github/comments/comment-body-indent'
import { JIRA_PAYLOAD_CHUNK_CHARS, JIRA_PAYLOAD_MAX_CHARS } from '#shared/jira/jira-payload-stream'
import { notShared, defineMethod, defineStreamingMethod, type RpcContext } from '../../../core'
import { rememberClientWrite } from '../../client-writes/client-write-answers'
import { assertIntegrationCredentialCaller } from '../../../callers/integration-credential-caller'
import { JIRA_ATTACHMENT_IMAGE_METHODS } from './jira-attachment-image'
import { JIRA_PROJECT_METHODS } from './jira-project-methods'
import { jiraStatusOptions } from './jira-refused-sites'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { JiraFavouriteFilterParams } from '#shared/rpc-contract/jira/jira-favourite-filter-params'
import {
  AssignableUsers,
  GenerateIssueSummary,
  CancelGenerateIssueSummary,
  Connect,
  CreateIssue,
  IssueComment,
  IssueKey,
  IssueUpdate,
  ListIssues,
  SearchIssues,
  SelectSite,
  SiteSelection,
  UserSearch
} from '#shared/rpc-contract/jira/jira-params'

/** Emits a Jira result over RPC, normalizing it to the shape clients decode. */
function emitJiraPayload(value: unknown, emit: (result: unknown) => void): void {
  const payload = JSON.stringify(value)
  if (payload.length > JIRA_PAYLOAD_MAX_CHARS) {
    throw new Error('Jira payload exceeded the transfer limit.')
  }
  // Chunk inline images under the remote WebSocket's 1 MiB frame cap, including SSH.
  for (let offset = 0; offset < payload.length; offset += JIRA_PAYLOAD_CHUNK_CHARS) {
    emit({ type: 'chunk', content: payload.slice(offset, offset + JIRA_PAYLOAD_CHUNK_CHARS) })
  }
  emit({ type: 'end' })
}

function generationOwner(context: Pick<RpcContext, 'pairedDeviceId' | 'caller'>): string {
  // One-shot RPCs use different sockets for Generate and Stop.
  if (context.pairedDeviceId) {
    return `device:${context.pairedDeviceId}`
  }
  if (context.caller?.kind === 'paired-device') {
    return `device:${context.caller.deviceId}`
  }
  if (context.caller?.kind === 'local-cli') {
    return 'local-cli'
  }
  throw new Error('A title generation request needs an authenticated connection.')
}

const JIRA_ACCESS_CHANGE_REFUSAL =
  "An agent's CLI cannot change this server's Jira access over a pairing. Change Jira access in Orca Settings > Integrations."

export const JIRA_METHODS = [
  ...JIRA_ATTACHMENT_IMAGE_METHODS,
  ...JIRA_PROJECT_METHODS,
  defineMethod({
    name: 'jira.generateIssueSummary',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: GenerateIssueSummary,
    handler: (params, context) =>
      context.runtime.jiraGenerateIssueSummary(params, generationOwner(context), context.signal)
  }),
  defineMethod({
    name: 'jira.cancelGenerateIssueSummary',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: CancelGenerateIssueSummary,
    handler: (params, context) =>
      context.runtime.jiraCancelGenerateIssueSummary(params, generationOwner(context))
  }),
  defineMethod({
    name: 'jira.connect',
    ...notShared('accounts-admin'),
    // A phone's Jira setup sheet stores a site token on the tracker host, as linear.connect does.
    callers: { phone: 'default-scope-host', teammate: 'refused' },
    params: Connect,
    handler: async (params, context) => {
      assertIntegrationCredentialCaller(context, JIRA_ACCESS_CHANGE_REFUSAL)
      return context.runtime.jiraConnect({
        siteUrl: params.siteUrl.trim(),
        email: params.email?.trim() ?? '',
        apiToken: params.apiToken.trim(),
        authType: params.authType
      })
    }
  }),
  defineMethod({
    name: 'jira.disconnect',
    ...notShared('accounts-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: SiteSelection,
    handler: async (params, context) => {
      assertIntegrationCredentialCaller(context, JIRA_ACCESS_CHANGE_REFUSAL)
      return context.runtime.jiraDisconnect(params?.siteId)
    }
  }),
  defineMethod({
    name: 'jira.selectSite',
    ...notShared('accounts-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: SelectSite,
    handler: async (params, context) => {
      assertIntegrationCredentialCaller(context, JIRA_ACCESS_CHANGE_REFUSAL)
      return context.runtime.jiraSelectSite(params.siteId.trim(), jiraStatusOptions(context))
    }
  }),
  defineMethod({
    name: 'jira.status',
    ...notShared('workspace'),
    callers: { phone: 'default-scope-host', teammate: 'refused' },
    params: null,
    handler: async (_params, context) => context.runtime.jiraStatus(jiraStatusOptions(context))
  }),
  defineMethod({
    name: 'jira.readStatus',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_params, context) => context.runtime.jiraReadStatus(jiraStatusOptions(context))
  }),
  defineMethod({
    name: 'jira.testConnection',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: SiteSelection,
    handler: async (params, { runtime }) => runtime.jiraTestConnection(params?.siteId)
  }),
  defineMethod({
    name: 'jira.searchIssues',
    ...notShared('workspace'),
    callers: { phone: 'default-scope-host', teammate: 'refused' },
    params: SearchIssues,
    handler: async (params, { runtime, signal }) =>
      runtime.jiraSearchIssues(
        params.jql,
        params.limit,
        params.siteId,
        signal,
        params.strict,
        params.reportUnreadableSites
      )
  }),
  defineMethod({
    name: 'jira.listIssues',
    ...notShared('workspace'),
    callers: { phone: 'default-scope-host', teammate: 'refused' },
    params: ListIssues,
    handler: async (params, { runtime }) =>
      runtime.jiraListIssues(
        params?.filter,
        params?.limit,
        params?.siteId,
        params?.strict,
        params?.filters,
        params?.reportUnreadableSites
      )
  }),
  defineMethod({
    name: 'jira.getIssue',
    ...notShared('workspace'),
    callers: { phone: 'default-scope-host', teammate: 'refused' },
    params: IssueKey,
    handler: async (params, { runtime }) =>
      runtime.jiraGetIssue(
        params.key.trim(),
        params.siteId,
        params.strict,
        params.mediaFormat,
        params.reportUnreadableSites
      )
  }),
  defineMethod({
    name: 'jira.lookupIssueSummary',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: IssueKey,
    handler: async (params, { runtime, signal }) => {
      if (!params.siteId) {
        throw new Error('Site ID is required')
      }
      return runtime.jiraLookupIssueSummary(params.key.trim(), params.siteId, signal)
    }
  }),
  defineStreamingMethod({
    name: 'jira.getIssueStream',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: IssueKey,
    handler: async (params, { runtime }, emit) => {
      emitJiraPayload(
        await runtime.jiraGetIssue(
          params.key.trim(),
          params.siteId,
          params.strict,
          params.mediaFormat,
          params.reportUnreadableSites
        ),
        emit
      )
    }
  }),
  defineMethod({
    name: 'jira.createIssue',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: CreateIssue,
    handler: (params, context) =>
      rememberClientWrite('jira.createIssue', params.clientWriteId, context, async () =>
        context.runtime.jiraCreateIssue({
          siteId: params.siteId,
          projectId: params.projectId.trim(),
          issueTypeId: params.issueTypeId.trim(),
          title: params.title.trim(),
          description: params.description?.trim() || undefined,
          customFields: params.customFields,
          userFieldKeys: params.userFieldKeys
        })
      )
  }),
  defineMethod({
    name: 'jira.updateIssue',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: IssueUpdate,
    handler: async (params, { runtime }) =>
      runtime.jiraUpdateIssue(params.key.trim(), params.updates, params.siteId)
  }),
  defineMethod({
    name: 'jira.addIssueComment',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: IssueComment,
    handler: (params, context) =>
      rememberClientWrite('jira.addIssueComment', params.clientWriteId, context, async () =>
        context.runtime.jiraAddIssueComment(
          params.key.trim(),
          commentBodyKeepingBlockIndent(params.body),
          params.siteId
        )
      )
  }),
  defineMethod({
    name: 'jira.issueComments',
    ...notShared('workspace'),
    callers: { phone: 'default-scope-host', teammate: 'refused' },
    params: IssueKey,
    handler: async (params, { runtime }) =>
      runtime.jiraIssueComments(params.key.trim(), params.siteId, params.strict, params.mediaFormat)
  }),
  defineStreamingMethod({
    name: 'jira.issueCommentsStream',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: IssueKey,
    handler: async (params, { runtime }, emit) => {
      emitJiraPayload(
        await runtime.jiraIssueComments(
          params.key.trim(),
          params.siteId,
          params.strict,
          params.mediaFormat
        ),
        emit
      )
    }
  }),
  defineMethod({
    name: 'jira.listFavouriteFilters',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: JiraFavouriteFilterParams,
    handler: async (
      params,
      { runtime, signal }
    ): Promise<RpcResultByMethod['jira.listFavouriteFilters']> =>
      runtime.jiraListFavouriteFilters(params.siteId, signal)
  }),
  defineMethod({
    name: 'jira.listPriorities',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: SiteSelection,
    handler: async (params, { runtime }) =>
      runtime.jiraListPriorities(params?.siteId, params?.strict)
  }),
  defineMethod({
    name: 'jira.listAssignableUsers',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: AssignableUsers,
    handler: async (params, { runtime }) =>
      runtime.jiraListAssignableUsers(params.key.trim(), params.query, params.siteId, params.strict)
  }),
  defineMethod({
    name: 'jira.searchUsers',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: UserSearch,
    handler: async (params, { runtime }) => runtime.jiraSearchUsers(params.query, params.siteId)
  }),
  defineMethod({
    name: 'jira.listTransitions',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: IssueKey,
    handler: async (params, { runtime }) =>
      runtime.jiraListTransitions(params.key.trim(), params.siteId, params.strict)
  })
]
