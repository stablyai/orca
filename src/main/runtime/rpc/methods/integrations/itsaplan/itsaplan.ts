import { defineMethod, notShared } from '../../../core'
import { assertIntegrationCredentialCaller } from '../../../callers/integration-credential-caller'
import {
  AddComment,
  Connect,
  CreateIssue,
  DetectApiUrl,
  IssueId,
  ListIssues,
  ListProjects,
  ProjectRef,
  UpdateIssue
} from '../../../../../../shared/rpc-contract/itsaplan/itsaplan-params'

const ITSAPLAN_ACCESS_CHANGE_REFUSAL =
  "An agent's CLI cannot change this server's It's a Plan access over a pairing. Change It's a Plan access in Orca Settings > Integrations."

export const ITSAPLAN_METHODS = [
  defineMethod({
    name: 'itsaplan.detectApiUrl',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: DetectApiUrl,
    handler: async (params, { runtime }) => runtime.itsaplanDetectApiUrl(params)
  }),
  defineMethod({
    name: 'itsaplan.connect',
    ...notShared('accounts-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: Connect,
    handler: async (params, context) => {
      assertIntegrationCredentialCaller(context, ITSAPLAN_ACCESS_CHANGE_REFUSAL)
      return context.runtime.itsaplanConnect(params)
    }
  }),
  defineMethod({
    name: 'itsaplan.disconnect',
    ...notShared('accounts-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_params, context) => {
      assertIntegrationCredentialCaller(context, ITSAPLAN_ACCESS_CHANGE_REFUSAL)
      return context.runtime.itsaplanDisconnect()
    }
  }),
  defineMethod({
    name: 'itsaplan.status',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_params, { runtime }) => runtime.itsaplanStatus()
  }),
  defineMethod({
    name: 'itsaplan.testConnection',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_params, { runtime }) => runtime.itsaplanTestConnection()
  }),
  defineMethod({
    name: 'itsaplan.listProjects',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: ListProjects,
    handler: async (params, { runtime }) => runtime.itsaplanListProjects(params)
  }),
  defineMethod({
    name: 'itsaplan.getProjectMetadata',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: ProjectRef,
    handler: async (params, { runtime }) => runtime.itsaplanGetProjectMetadata(params)
  }),
  defineMethod({
    name: 'itsaplan.listIssues',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: ListIssues,
    handler: async (params, { runtime }) => runtime.itsaplanListIssues(params)
  }),
  defineMethod({
    name: 'itsaplan.getIssue',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: IssueId,
    handler: async (params, { runtime }) => runtime.itsaplanGetIssue(params)
  }),
  defineMethod({
    name: 'itsaplan.createIssue',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: CreateIssue,
    handler: async (params, { runtime }) => runtime.itsaplanCreateIssue(params)
  }),
  defineMethod({
    name: 'itsaplan.updateIssue',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: UpdateIssue,
    handler: async (params, { runtime }) => runtime.itsaplanUpdateIssue(params)
  }),
  defineMethod({
    name: 'itsaplan.addComment',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: AddComment,
    handler: async (params, { runtime }) => runtime.itsaplanAddComment(params)
  })
]
