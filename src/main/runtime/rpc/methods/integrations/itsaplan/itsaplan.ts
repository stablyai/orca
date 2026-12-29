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
} from '#shared/rpc-contract/itsaplan/itsaplan-params'

const ITSAPLAN_ACCESS_CHANGE_REFUSAL =
  "An agent's CLI cannot change this server's It's a Plan access over a pairing. Change It's a Plan access in Orca Settings > Integrations."

async function loadCommands() {
  const { RuntimeItsaplanCommands } =
    await import('../../../../integrations/itsaplan/runtime-itsaplan-commands')
  return new RuntimeItsaplanCommands()
}

export const ITSAPLAN_METHODS = [
  defineMethod({
    name: 'itsaplan.detectApiUrl',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: DetectApiUrl,
    handler: async (params) => (await loadCommands()).itsaplanDetectApiUrl(params)
  }),
  defineMethod({
    name: 'itsaplan.connect',
    ...notShared('accounts-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: Connect,
    handler: async (params, context) => {
      assertIntegrationCredentialCaller(context, ITSAPLAN_ACCESS_CHANGE_REFUSAL)
      return (await loadCommands()).itsaplanConnect(params)
    }
  }),
  defineMethod({
    name: 'itsaplan.disconnect',
    ...notShared('accounts-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_params, context) => {
      assertIntegrationCredentialCaller(context, ITSAPLAN_ACCESS_CHANGE_REFUSAL)
      return (await loadCommands()).itsaplanDisconnect()
    }
  }),
  defineMethod({
    name: 'itsaplan.status',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async () => (await loadCommands()).itsaplanStatus()
  }),
  defineMethod({
    name: 'itsaplan.testConnection',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async () => (await loadCommands()).itsaplanTestConnection()
  }),
  defineMethod({
    name: 'itsaplan.listProjects',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: ListProjects,
    handler: async (params) => (await loadCommands()).itsaplanListProjects(params)
  }),
  defineMethod({
    name: 'itsaplan.getProjectMetadata',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: ProjectRef,
    handler: async (params) => (await loadCommands()).itsaplanGetProjectMetadata(params)
  }),
  defineMethod({
    name: 'itsaplan.listIssues',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: ListIssues,
    handler: async (params) => (await loadCommands()).itsaplanListIssues(params)
  }),
  defineMethod({
    name: 'itsaplan.getIssue',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: IssueId,
    handler: async (params) => (await loadCommands()).itsaplanGetIssue(params)
  }),
  defineMethod({
    name: 'itsaplan.createIssue',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: CreateIssue,
    handler: async (params) => (await loadCommands()).itsaplanCreateIssue(params)
  }),
  defineMethod({
    name: 'itsaplan.updateIssue',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: UpdateIssue,
    handler: async (params) => (await loadCommands()).itsaplanUpdateIssue(params)
  }),
  defineMethod({
    name: 'itsaplan.addComment',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: AddComment,
    handler: async (params) => (await loadCommands()).itsaplanAddComment(params)
  })
]
