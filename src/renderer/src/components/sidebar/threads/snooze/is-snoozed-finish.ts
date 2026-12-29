import type { AgentTurnOutcome } from '#shared/agent-status/lifecycle/agent-turn-outcome'
import {
  isQuietThreadFinish,
  isQuietWorkerPrompt,
  type ThreadNotificationIdentity
} from '#shared/notifications/thread-snooze'
import type { SavedThread } from '../thread-record'
import { useUnifiedThreads } from '../unified/unified-threads-store'

type FinishIdentity = Pick<SavedThread, 'workspace'> & {
  requests?: readonly string[]
  faultAt?: number
  dispatch?: string
} & Partial<Pick<SavedThread, 'host' | 'agent' | 'provider' | 'sentAt'>>

export function notificationIdentity(record: SavedThread): ThreadNotificationIdentity {
  return {
    sentAt: record.sentAt ?? record.at,
    agent: record.agent,
    provider: record.provider ?? undefined,
    requests: record.snoozedPromptIds,
    faultAt: record.snoozedFault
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
        isQuietWorkerPrompt(lead.snoozedWorkers, paneKey, {
          state: agentState,
          outcome,
          dispatch: identity.dispatch,
          requests: identity.requests
        })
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
      requests: identity.requests,
      faultAt: identity.faultAt
    })
  )
}
