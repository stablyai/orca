import { randomUUID } from 'node:crypto'
import {
  QuiboAnswerTicketParams,
  QuiboCancelTicketParams,
  QuiboEditTicketParams,
  QuiboCreateTicketParams,
  QuiboDecideApprovalParams,
  QuiboGetAutoStartParams,
  QuiboGetOrgDirectoryParams,
  QuiboGetOrgSnapshotParams,
  QuiboGetRepeatedFailuresParams,
  QuiboGetRunAgentsParams,
  QuiboGetTicketChangesParams,
  QuiboGetTicketCommentsParams,
  QuiboGetTicketDiagramsParams,
  QuiboGetTicketStepsParams,
  QuiboGetUsageParams,
  QuiboInviteMemberParams,
  QuiboLaunchTicketParams,
  QuiboMakeTicketDiagramsParams,
  QuiboPostTicketDiagramsParams,
  QuiboSetAutoStartParams,
  QuiboSetRunAgentsParams,
  QuiboStartEvaluationParams
} from '../../../../../shared/rpc-contract/quibo/control-room-params'
import {
  cancelQuiboTicket,
  decideQuiboApproval,
  getQuiboMachineHealth,
  getQuiboOrgSnapshot,
  listQuiboOrgs,
  launchQuiboTicket
} from '../../../../quibo-control-room/control-room-service'
import { listQuiboCloudSessions } from '../../../../quibo-control-room/cloud-sessions/cloud-session-service'
import { getQuiboAutoStart, setQuiboAutoStart } from '../../../../quibo-control-room/org-auto-start'
import { createQuiboTicket } from '../../../../quibo-control-room/org-create-ticket'
import { getQuiboOrgDirectory } from '../../../../quibo-control-room/org-directory'
import { startQuiboEvaluation } from '../../../../quibo-control-room/org-evaluation'
import { getQuiboRepeatedFailures } from '../../../../quibo-control-room/org-failures'
import { noticeOrganisationApps } from '../../../../quibo-control-room/organisation-secrets/organisation-secrets-service'
import { inviteQuiboMember } from '../../../../quibo-control-room/org-invite-member'
import { getQuiboEvals, getQuiboUsage } from '../../../../quibo-control-room/org-usage'
import {
  getQuiboRunAgents,
  setQuiboRunAgents
} from '../../../../quibo-control-room/run-agents/run-agents-switch'
import {
  getQuiboTicketChanges,
  getQuiboTicketDiagrams,
  makeQuiboTicketDiagrams,
  postQuiboTicketDiagrams
} from '../../../../quibo-control-room/ticket-changes/ticket-changes-service'
import { answerQuiboTicket } from '../../../../quibo-control-room/answer-ticket'
import { editQuiboTicket } from '../../../../quibo-control-room/edit-ticket'
import { getQuiboTicketComments } from '../../../../quibo-control-room/ticket-comments'
import { getQuiboTicketSteps } from '../../../../quibo-control-room/ticket-steps'
import { watchQuiboOrgChanges } from '../../../../quibo-control-room/watch-org-changes'
import {
  defineMethod,
  defineStreamingMethod,
  InvalidArgumentError,
  type RpcContext
} from '../../core'
import { bindStructuredAgentSessionStream } from '../structured-sessions/subscriptions/structured-agent-session-status-stream'
import { QUIBO_GITHUB_METHODS } from './github'
import { QUIBO_SECRET_METHODS } from './secrets'

/** Open until the app stops listening or its connection ends. */
async function watchOrg(
  orgName: string,
  context: RpcContext,
  emit: (result: unknown) => void
): Promise<void> {
  const stop = new AbortController()
  const { close } = bindStructuredAgentSessionStream(
    context,
    `quibo-watch-org:${randomUUID()}`,
    () => stop.abort()
  )
  try {
    await watchQuiboOrgChanges(orgName, () => emit({ type: 'changed' }), stop.signal)
  } finally {
    close()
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
  defineStreamingMethod({
    name: 'quibo.watchOrg',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboGetOrgSnapshotParams,
    handler: ({ orgName }, context, emit) => watchOrg(orgName, context, emit)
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
    name: 'quibo.getRunAgents',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboGetRunAgentsParams,
    handler: async ({ orgName }) => getQuiboRunAgents(orgName)
  }),
  defineMethod({
    name: 'quibo.setRunAgents',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboSetRunAgentsParams,
    handler: async ({ orgName, enabled, password }, { caller, plugin }) => {
      // It is this computer's password, so only its own window may ask for it.
      if (caller?.kind !== 'desktop' || plugin) {
        throw new InvalidArgumentError('Change this in Quibo on the computer itself.')
      }
      return setQuiboRunAgents(orgName, enabled, password)
    }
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
    name: 'quibo.answerTicket',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboAnswerTicketParams,
    handler: async (params) => answerQuiboTicket(params)
  }),
  defineMethod({
    name: 'quibo.cancelTicket',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboCancelTicketParams,
    handler: async (params) => cancelQuiboTicket(params)
  }),
  defineMethod({
    name: 'quibo.editTicket',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboEditTicketParams,
    handler: async (params) => editQuiboTicket(params)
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
    name: 'quibo.getTicketComments',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboGetTicketCommentsParams,
    handler: async (params) => getQuiboTicketComments(params)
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
  ...QUIBO_GITHUB_METHODS,
  defineMethod({
    name: 'quibo.getMachineHealth',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_params, { runtime }) => getQuiboMachineHealth(runtime)
  }),
  ...QUIBO_SECRET_METHODS
]
