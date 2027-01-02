import {
  cloudChatAgentFor,
  cloudChatProvider,
  launchSettingsAgent,
  type CloudChatAgent
} from '#shared/agent-launch/cloud/cloud-chat-agent'
import type { AgentLaunchModeReceipt } from '#shared/agent-launch/contracts/agent-launch-intent'
import type { CloudWorkerErrorCode } from '#shared/orchestration/workers/cloud-worker-error-codes'
import { hostRunsCloudChats } from '../../../../../../../cloud-chat/launch/cloud-chat-bridge-launch'
import { getStructuredAgentSessionHost } from '../../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../../../../../orchestration/addressing/orchestration-caller-identity'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import { cloudWorkerOf } from '../../../../../../orchestration/workers/cloud/cloud-worker'
import { cloudWorkerStartBlock } from '../../../../../../orchestration/workers/cloud/cloud-worker-admission'
import { otherVendorBlock } from '../../../../../../orchestration/workers/cloud/cloud-worker-vendor-consent'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'

export function refuseCloudWorker(
  code: CloudWorkerErrorCode | 'invalid_argument',
  message: string
): never {
  throw new OrchestrationError(code, `${message} No effects were applied.`, {
    effectsApplied: false
  })
}

/** The cloud works with the GitHub account connected there, which Orca can't keep out of a task. */
export function refuseCloudWorkerOnPersonsGitHub(): never {
  return refuseCloudWorker(
    'cloud_worker_unsupported',
    "The cloud works with the person's GitHub account, which this bot's work must not use. Run the task here without --cloud."
  )
}

function callerChatAgent(caller: OrchestrationEntryCaller | undefined): string | null {
  const sessionId = sessionCallerOf(caller)?.sessionId
  const chat = sessionId ? getStructuredAgentSessionHost()?.deps.store.getRecord(sessionId) : null
  return chat ? launchSettingsAgent(chat.provider) : null
}

/** Checked first so a refusal costs nothing, and again in the same turn of the event loop that saves
 *  the Dispatch. */
export function requireCloudWorkerAdmission(
  setting: { cloudWorkersEnabled(workspaceId: string): boolean },
  db: OrchestrationDb,
  caller: OrchestrationEntryCaller | undefined
): void {
  const block = cloudWorkerStartBlock(setting, db, sessionCallerOf(caller))
  if (block) {
    refuseCloudWorker(block.code, block.message)
  }
}

export async function requireCloudWorkerVendor(
  agent: CloudChatAgent,
  caller: OrchestrationEntryCaller | undefined
): Promise<void> {
  const sessionId = sessionCallerOf(caller)?.sessionId
  const own = callerChatAgent(caller)
  const block = sessionId && own ? await otherVendorBlock(sessionId, own, agent) : null
  if (block) {
    refuseCloudWorker(block.code, block.message)
  }
}

/** The start with the agent whose cloud runs it named: its own chat's, unless `--agent` names
 *  another. A start without `--cloud` is returned as it came. */
export function withCloudWorkerAgent<
  P extends { cloud?: string; agent?: string; retryOf?: string }
>(
  params: P,
  setting: { cloudWorkersEnabled(workspaceId: string): boolean },
  db: OrchestrationDb,
  caller: OrchestrationEntryCaller | undefined
): P {
  if (params.cloud === undefined) {
    if (params.retryOf && cloudWorkerOf(db, params.retryOf)) {
      refuseCloudWorker(
        'invalid_argument',
        `Dispatch ${params.retryOf} ran in the cloud. Retry it there with --cloud "<why>", or start its task here without --retry-of.`
      )
    }
    return params
  }
  requireCloudWorkerAdmission(setting, db, caller)
  const agent = params.agent ?? callerChatAgent(caller) ?? 'this agent'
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
