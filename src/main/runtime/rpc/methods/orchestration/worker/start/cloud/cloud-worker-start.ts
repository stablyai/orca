import {
  cloudChatAgentFor,
  cloudChatProvider,
  launchSettingsAgent,
  type CloudChatAgent
} from '../../../../../../../../shared/agent-launch/cloud/cloud-chat-agent'
import type { AgentLaunchModeReceipt } from '../../../../../../../../shared/agent-launch/contracts/agent-launch-intent'
import { hostRunsCloudChats } from '../../../../../../../cloud-chat/launch/cloud-chat-bridge-launch'
import { getStructuredAgentSessionHost } from '../../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../../../../../orchestration/addressing/orchestration-caller-identity'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import { cloudWorkerOf } from '../../../../../../orchestration/workers/cloud/cloud-worker'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'

export function refuseCloudWorker(code: string, message: string): never {
  throw new OrchestrationError(code, `${message} No effects were applied.`, {
    effectsApplied: false
  })
}

/** The start with the agent whose cloud runs it named: its own chat's, unless `--agent` names
 *  another. A start without `--cloud` is returned as it came. */
export function withCloudWorkerAgent<
  P extends { cloud?: string; agent?: string; retryOf?: string }
>(params: P, db: OrchestrationDb, caller: OrchestrationEntryCaller | undefined): P {
  if (params.cloud === undefined) {
    if (params.retryOf && cloudWorkerOf(db, params.retryOf)) {
      refuseCloudWorker(
        'invalid_argument',
        `Dispatch ${params.retryOf} ran in the cloud. Retry it there with --cloud "<why>", or start its task here without --retry-of.`
      )
    }
    return params
  }
  const sessionId = sessionCallerOf(caller)?.sessionId
  const chat = sessionId ? getStructuredAgentSessionHost()?.deps.store.getRecord(sessionId) : null
  if (!chat) {
    refuseCloudWorker(
      'cloud_worker_needs_chat',
      '--cloud works only from an agent in an Orca chat on this computer. Run the task here without --cloud.'
    )
  }
  const agent = params.agent ?? launchSettingsAgent(chat.provider)
  if (!hostRunsCloudChats() || !cloudChatAgentFor(agent)) {
    refuseCloudWorker(
      'cloud_worker_unsupported',
      `Orca can't start ${agent} in the cloud from this computer. Run the task here without --cloud.`
    )
  }
  return { ...params, agent }
}

/** Where a `--cloud` start runs; null for any other start. */
export function cloudWorkerAgent(params: {
  cloud?: string
  agent?: string
}): CloudChatAgent | null {
  return params.cloud !== undefined && params.agent ? cloudChatAgentFor(params.agent) : null
}

/** A cloud worker is always a chat: no terminal can show or settle it. */
export function cloudWorkerMode(params: {
  cloud?: string
  agent?: string
}): AgentLaunchModeReceipt | null {
  const agent = cloudWorkerAgent(params)
  return (
    agent && {
      mode: 'structured',
      preferred: 'structured',
      reason: 'requested',
      detail: `--cloud runs this worker in ${cloudChatProvider(agent).label}, as a chat.`
    }
  )
}
