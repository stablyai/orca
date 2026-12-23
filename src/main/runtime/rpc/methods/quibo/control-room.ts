import {
  QuiboCreateTicketParams,
  QuiboDecideApprovalParams,
  QuiboDeleteSecretParams,
  QuiboGetAgentSecretSwitchParams,
  QuiboGetAutoStartParams,
  QuiboGetGithubRepositoryFactsParams,
  QuiboGetOrgDirectoryParams,
  QuiboGetOrgSnapshotParams,
  QuiboGetRepeatedFailuresParams,
  QuiboGetTicketChangesParams,
  QuiboGetTicketDiagramsParams,
  QuiboGetTicketStepsParams,
  QuiboGetUsageParams,
  QuiboInviteMemberParams,
  QuiboLaunchTicketParams,
  QuiboListSecretsParams,
  QuiboMakeTicketDiagramsParams,
  QuiboPostTicketDiagramsParams,
  QuiboRunBrokeredParams,
  QuiboSetAgentSecretSwitchParams,
  QuiboSetAutoStartParams,
  QuiboSetSecretParams,
  QuiboStartEvaluationParams
} from '../../../../../shared/rpc-contract/quibo/control-room-params'
import {
  decideQuiboApproval,
  getQuiboMachineHealth,
  getQuiboOrgSnapshot,
  listQuiboOrgs,
  launchQuiboTicket
} from '../../../../quibo-control-room/control-room-service'
import { listQuiboCloudSessions } from '../../../../quibo-control-room/cloud-sessions/cloud-session-service'
import { listQuiboGithubRepositories } from '../../../../quibo-control-room/github-repositories'
import {
  getAgentSecretSwitch,
  setAgentSecretSwitch
} from '../../../../quibo-control-room/credential-broker/broker-turn-on'
import { runBrokerCall } from '../../../../quibo-control-room/credential-broker/credential-broker'
import { getQuiboGithubRepositoryFacts } from '../../../../quibo-control-room/github-repository-facts'
import { getQuiboAutoStart, setQuiboAutoStart } from '../../../../quibo-control-room/org-auto-start'
import { createQuiboTicket } from '../../../../quibo-control-room/org-create-ticket'
import { getQuiboOrgDirectory } from '../../../../quibo-control-room/org-directory'
import { startQuiboEvaluation } from '../../../../quibo-control-room/org-evaluation'
import { getQuiboRepeatedFailures } from '../../../../quibo-control-room/org-failures'
import {
  deleteQuiboSecret,
  listQuiboSecrets,
  noticeOrganisationApps,
  setQuiboSecret,
  withdrawForgottenOrganisations
} from '../../../../quibo-control-room/organisation-secrets/organisation-secrets-service'
import { inviteQuiboMember } from '../../../../quibo-control-room/org-invite-member'
import { getQuiboEvals, getQuiboUsage } from '../../../../quibo-control-room/org-usage'
import {
  getQuiboTicketChanges,
  getQuiboTicketDiagrams,
  makeQuiboTicketDiagrams,
  postQuiboTicketDiagrams
} from '../../../../quibo-control-room/ticket-changes/ticket-changes-service'
import { getQuiboTicketSteps } from '../../../../quibo-control-room/ticket-steps'
import { isPersonRpcCaller } from '../../callers/rpc-caller-identity'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../core'

/** An agent's CLI must not learn which secrets exist, nor replace one. */
function peopleOnly(context: RpcContext): void {
  if (!isPersonRpcCaller(context)) {
    throw new InvalidArgumentError('Only a person using Quibo can see or change these secrets.')
  }
}

export const QUIBO_CONTROL_ROOM_METHODS = [
  defineMethod({
    name: 'quibo.listOrgs',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async () => listQuiboOrgs()
  }),
  defineMethod({
    name: 'quibo.getOrgSnapshot',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboGetOrgSnapshotParams,
    handler: async ({ orgName }, { runtime }) => {
      const snapshot = await getQuiboOrgSnapshot(orgName, runtime)
      void noticeOrganisationApps(orgName, snapshot, runtime)
      return snapshot
    }
  }),
  defineMethod({
    name: 'quibo.getOrgDirectory',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboGetOrgDirectoryParams,
    handler: async ({ orgName }) => getQuiboOrgDirectory(orgName)
  }),
  defineMethod({
    name: 'quibo.getAutoStart',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboGetAutoStartParams,
    handler: async ({ orgName }) => getQuiboAutoStart(orgName)
  }),
  defineMethod({
    name: 'quibo.setAutoStart',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboSetAutoStartParams,
    handler: async ({ orgName, enabled }) => setQuiboAutoStart(orgName, enabled)
  }),
  defineMethod({
    name: 'quibo.getUsage',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboGetUsageParams,
    handler: async (params) => getQuiboUsage(params)
  }),
  defineMethod({
    name: 'quibo.getEvals',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboGetUsageParams,
    handler: async (params) => getQuiboEvals(params)
  }),
  defineMethod({
    name: 'quibo.startEvaluation',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboStartEvaluationParams,
    handler: async (params) => startQuiboEvaluation(params)
  }),
  defineMethod({
    name: 'quibo.getRepeatedFailures',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboGetRepeatedFailuresParams,
    handler: async ({ orgName }) => getQuiboRepeatedFailures(orgName)
  }),
  defineMethod({
    name: 'quibo.decideApproval',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboDecideApprovalParams,
    handler: async (params) => decideQuiboApproval(params)
  }),
  defineMethod({
    name: 'quibo.launchTicket',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboLaunchTicketParams,
    handler: async (params) => launchQuiboTicket(params)
  }),
  defineMethod({
    name: 'quibo.createTicket',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboCreateTicketParams,
    handler: async (params) => createQuiboTicket(params)
  }),
  defineMethod({
    name: 'quibo.inviteMember',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboInviteMemberParams,
    handler: async (params) => inviteQuiboMember(params)
  }),
  defineMethod({
    name: 'quibo.getTicketChanges',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboGetTicketChangesParams,
    handler: async (params, { runtime }) => getQuiboTicketChanges(params, runtime)
  }),
  defineMethod({
    name: 'quibo.getTicketSteps',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboGetTicketStepsParams,
    handler: async (params) => getQuiboTicketSteps(params)
  }),
  defineMethod({
    name: 'quibo.getTicketDiagrams',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboGetTicketDiagramsParams,
    handler: async (params) => getQuiboTicketDiagrams(params)
  }),
  defineMethod({
    name: 'quibo.makeTicketDiagrams',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboMakeTicketDiagramsParams,
    handler: async (params, { runtime }) => makeQuiboTicketDiagrams(params, runtime)
  }),
  defineMethod({
    name: 'quibo.postTicketDiagrams',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboPostTicketDiagramsParams,
    handler: async (params) => postQuiboTicketDiagrams(params)
  }),
  defineMethod({
    name: 'quibo.listCloudSessions',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async () => listQuiboCloudSessions()
  }),
  defineMethod({
    name: 'quibo.listGithubRepositories',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async () => listQuiboGithubRepositories()
  }),
  defineMethod({
    name: 'quibo.getGithubRepositoryFacts',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboGetGithubRepositoryFactsParams,
    handler: async (params) => getQuiboGithubRepositoryFacts(params)
  }),
  defineMethod({
    name: 'quibo.getMachineHealth',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_params, { runtime }) => getQuiboMachineHealth(runtime)
  }),
  defineMethod({
    name: 'quibo.listSecrets',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboListSecretsParams,
    handler: async (params, context) => {
      peopleOnly(context)
      return listQuiboSecrets(params, context.runtime)
    }
  }),
  defineMethod({
    name: 'quibo.setSecret',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboSetSecretParams,
    handler: async (params, context) => {
      peopleOnly(context)
      return setQuiboSecret(params, context.runtime)
    }
  }),
  defineMethod({
    name: 'quibo.deleteSecret',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboDeleteSecretParams,
    handler: async (params, context) => {
      peopleOnly(context)
      return deleteQuiboSecret(params, context.runtime)
    }
  }),
  defineMethod({
    name: 'quibo.getAgentSecretSwitch',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboGetAgentSecretSwitchParams,
    handler: async ({ orgName }) => getAgentSecretSwitch(orgName)
  }),
  defineMethod({
    name: 'quibo.setAgentSecretSwitch',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboSetAgentSecretSwitchParams,
    handler: async ({ orgName, enabled }, context) => {
      peopleOnly(context)
      return setAgentSecretSwitch(orgName, enabled, context.runtime)
    }
  }),
  defineMethod({
    name: 'quibo.runBrokered',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboRunBrokeredParams,
    handler: async ({ id }, context) => runBrokerCall(id, context.runtime)
  }),
  defineMethod({
    name: 'quibo.withdrawForgottenSecrets',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_params, context) => {
      peopleOnly(context)
      return withdrawForgottenOrganisations(context.runtime)
    }
  })
]
