import { isCloudChatAgent } from '#shared/agent-launch/cloud/cloud-chat-agent'
import { isAgentFullAccessBlocked } from '#shared/agent-launch/permissions/agent-full-access-policy'
import type { CloudWorkerErrorCode } from '#shared/orchestration/workers/cloud-worker-error-codes'
import { botOfHomeWorkspace } from '#shared/bots/workspaces/bot-homes'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { RuntimeStore } from '../../../construction/runtime-store-contract'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { chatWorkerDispatches } from '../turn-stops/chat-worker-error-escalation'
import { CLOUD_WORKERS_PER_CHAT, cloudWorkerSlotsUsed } from './cloud-worker-slots'

/** The host's setting, for chats whose own switch nobody has touched. A bot's own chats have no
 *  switch and can answer people who can't see this computer, so it never covers them. */
export function cloudWorkersOnByDefault(
  store: Partial<Pick<RuntimeStore, 'getSettings' | 'getBots'>> | null | undefined,
  workspaceId: string
): boolean {
  return (
    store?.getSettings?.()?.orchestrationCloudWorkersEnabled === true &&
    !botOfHomeWorkspace(store.getBots?.() ?? [], workspaceId)
  )
}

export type CloudWorkerBlock = { code: CloudWorkerErrorCode; message: string }

/** Why this chat's agent may not start cloud workers at all, whatever the task; null when it may.
 *  The chat's own switch wins over the host's setting in both directions. */
export function cloudWorkersBlock(
  chat: Pick<AgentSessionRecord, 'sessionId' | 'provider' | 'cloudWorkers' | 'options'>,
  enabledByDefault: boolean,
  db: OrchestrationDb | null
): CloudWorkerBlock | null {
  if (isCloudChatAgent(chat.provider) || (db && chatWorkerDispatches(chat.sessionId, db).length)) {
    return {
      code: 'cloud_worker_nested',
      message: "A worker can't start cloud workers. Do this part of the task yourself."
    }
  }
  if ((chat.cloudWorkers ?? (enabledByDefault ? 'on' : 'off')) === 'off') {
    return {
      code: 'cloud_workers_off',
      message:
        'Cloud workers are off for this chat. Only the person can turn them on, in Orca. Run the task here without --cloud.'
    }
  }
  if (isAgentFullAccessBlocked()) {
    return {
      code: 'cloud_worker_unsupported',
      message:
        "The person's team doesn't let agents run without asking, and a cloud worker never asks. Run the task here without --cloud."
    }
  }
  if (chat.options?.interactionMode === 'plan') {
    return {
      code: 'cloud_worker_plan_mode',
      message:
        "This chat is in plan mode, and a cloud worker could change files. Don't start one until the person leaves plan mode."
    }
  }
  return null
}

/** The whole gate for one start. Synchronous, so the caller can insert the Dispatch with nothing in
 *  between: a switch turned off or a slot taken meanwhile is always seen. */
export function cloudWorkerStartBlock(
  setting: { cloudWorkersEnabled(workspaceId: string): boolean },
  db: OrchestrationDb,
  caller: { sessionId: string; orcaSessionId: string } | null | undefined
): CloudWorkerBlock | null {
  const chat = caller && getStructuredAgentSessionHost()?.deps.store.getRecord(caller.sessionId)
  if (!chat) {
    return {
      code: 'cloud_worker_needs_chat',
      message:
        '--cloud works only from an agent in an Orca chat on this computer. Run the task here without --cloud.'
    }
  }
  const block = cloudWorkersBlock(chat, setting.cloudWorkersEnabled(chat.location.workspaceId), db)
  if (block) {
    return block
  }
  const used = cloudWorkerSlotsUsed(db, caller.orcaSessionId)
  return used < CLOUD_WORKERS_PER_CHAT
    ? null
    : {
        code: 'cloud_worker_limit',
        message: `This chat already has ${used} cloud workers that run or may still run, and the limit is ${CLOUD_WORKERS_PER_CHAT}. A Claude worker counts for 30 minutes after Stop, because its cloud can't be told to stop. Wait for one to finish, or run the task here without --cloud.`
      }
}
