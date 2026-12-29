import type { AgentTurnOutcome } from '#shared/agent-status/lifecycle/agent-turn-outcome'
import {
  isQuietThreadFinish,
  workerPromptMatch,
  type ThreadNotificationIdentity
} from '#shared/notifications/thread-snooze'
import type { SavedThread } from '../thread-record'
import { useUnifiedThreads } from '../unified/unified-threads-store'

type FinishIdentity = Pick<SavedThread, 'workspace'> & {
  requests?: readonly string[]
  faultAt?: number
  dispatch?: string
  promptAt?: number
} & Partial<
    Pick<SavedThread, 'host' | 'agent' | 'provider' | 'sentAt' | 'promptId' | 'promptInteractionId'>
  >

export function notificationIdentity(record: SavedThread): ThreadNotificationIdentity {
  return {
    sentAt: record.sentAt ?? record.promptAt ?? record.at,
    promptId: record.promptId,
    promptAt: record.promptAt,
    promptInteractionId: record.promptInteractionId,
    agent: record.agent,
    provider: record.provider ?? undefined,
    requests: record.snoozedPromptIds,
    faultAt: typeof record.snoozedFault === 'number' ? record.snoozedFault : undefined
  }
}

/** Delivery can beat both the wake timer and the sidebar's next status update. */
export function isSnoozedFinish(
  paneKey: string | undefined,
  agentState: string | undefined,
  outcome: AgentTurnOutcome | undefined,
  identity: FinishIdentity
): boolean {
  if (paneKey === undefined) {
    return false
  }
  const { snoozedPanes, records } = useUnifiedThreads.getState()
  if (identity.dispatch && identity.requests?.length) {
    for (const parent of snoozedPanes) {
      const lead = records.get(parent)
      if (
        lead &&
        (lead.snoozedUntil ?? 0) > Date.now() &&
        (!identity.host || identity.host === lead.host) &&
        workerPromptMatch(lead.snoozedWorkers, paneKey, {
          state: agentState,
          outcome,
          dispatch: identity.dispatch,
          requests: identity.requests
        }) === 'same'
      ) {
        return true
      }
    }
  }
  const record = snoozedPanes.has(paneKey) && records.get(paneKey)
  if (!record || (record.snoozedUntil ?? 0) <= Date.now()) {
    return false
  }
  return (
    record.workspace === identity.workspace &&
    (!identity.host || identity.host === record.host) &&
    isQuietThreadFinish(notificationIdentity(record), {
      state: agentState,
      outcome,
      agent: identity.agent,
      provider: identity.provider ?? undefined,
      sentAt: identity.sentAt,
      promptId: identity.promptId,
      promptAt: identity.promptAt,
      promptInteractionId: identity.promptInteractionId,
      requests: identity.requests,
      faultAt: identity.faultAt
    })
  )
}
