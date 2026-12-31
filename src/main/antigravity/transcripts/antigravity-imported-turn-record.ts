// Synthesizes per-turn lifecycle records and turn scopes for imported Antigravity transcript turns.

import type { AgentJournalItemIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import {
  agentJournalItemKey,
  type parseAgentJournalItemKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalTurnItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnScope } from '#shared/agent-session/journal/agent-session-journal-turn-scope'
import { agentJournalTurnBody } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { JournalReplacementItem } from '../../native-chat/agent-session-journal/context-epochs/journal-epoch-replacement'
import { createNewestItemWindow } from '../../native-chat/agent-session-journal/history-import/journal-newest-item-window'
import type { JournalLifecycleIdentityMutationInput } from '../../native-chat/agent-session-journal/writing/journal-lifecycle-mutation'
import { providerTimelineKeyPart } from '../../native-chat/agent-session-timeline/provider-timeline-identity'
import type { AntigravityTranscriptTurn } from './antigravity-transcript-turn-matching'

type AntigravityLegacyIdentity = Extract<AgentJournalItemIdentity, { provider: 'legacy' }>

type AntigravityLegacyItemMutation = Extract<
  JournalLifecycleIdentityMutationInput,
  { kind: 'item' }
> & {
  identity: AntigravityLegacyIdentity
}

export function antigravityLegacyRecordKind(
  parsedId: ReturnType<typeof parseAgentJournalItemKey>,
  providerSessionId: string
): 'step' | 'turn' | null {
  if (
    parsedId?.provider !== 'legacy' ||
    parsedId.agent !== 'antigravity' ||
    parsedId.sessionId !== providerSessionId
  ) {
    return null
  }
  if (parsedId.recordId.startsWith('step:')) {
    return 'step'
  }
  return parsedId.recordId.startsWith('turn:step:') ? 'turn' : null
}

function antigravityImportedTurnIdentity(
  providerSessionId: string,
  userRecordId: string
): AntigravityLegacyIdentity {
  return {
    provider: 'legacy',
    agent: 'antigravity',
    sessionId: providerSessionId,
    recordId: `turn:${userRecordId}`
  }
}

function clampCompletedAt(
  startedAt: number | undefined,
  completedAt: number | undefined
): number | undefined {
  if (completedAt === undefined) {
    return startedAt
  }
  return startedAt !== undefined ? Math.max(completedAt, startedAt) : completedAt
}

function antigravityImportedTurnBody(input: {
  providerSessionId: string
  userRecordId: string
  userItemId: string
  startedAt?: number
  completedAt?: number
}): AgentJournalTurnItem {
  const completedAt = clampCompletedAt(input.startedAt, input.completedAt)
  return agentJournalTurnBody({
    turnId: `p:${providerTimelineKeyPart(input.providerSessionId)}:imported:${input.userRecordId}`,
    state: 'completed',
    userItemId: input.userItemId,
    ...(input.startedAt !== undefined ? { startedAt: input.startedAt } : {}),
    ...(completedAt !== undefined ? { completedAt } : {})
  })
}

export function buildAntigravityReconcileInsertMutations(
  providerSessionId: string,
  turns: readonly AntigravityTranscriptTurn[]
): { mutation: AntigravityLegacyItemMutation; bodyDigest?: string }[] {
  const entries: { mutation: AntigravityLegacyItemMutation; bodyDigest?: string }[] = []
  for (const turn of turns) {
    let directAssistantScope: AgentJournalTurnScope = AGENT_JOURNAL_THREAD_SCOPE
    if (turn.user) {
      const userIdentity = {
        provider: 'legacy',
        agent: 'antigravity',
        sessionId: providerSessionId,
        recordId: turn.user.recordId
      } as const
      entries.push({
        mutation: {
          kind: 'item',
          identity: userIdentity,
          body: turn.user.body,
          turnScope: AGENT_JOURNAL_THREAD_SCOPE,
          ownerFence: 0,
          ...(turn.user.observedAt !== undefined ? { observedAt: turn.user.observedAt } : {}),
          echoOf: null
        },
        bodyDigest: turn.user.bodyDigest
      })
      const directAssistants = turn.assistants.filter((step) => !step.afterSystemMessage)
      if (directAssistants.length > 0) {
        const turnIdentity = antigravityImportedTurnIdentity(providerSessionId, turn.user.recordId)
        const completedAt =
          directAssistants.findLast((step) => step.observedAt !== undefined)?.observedAt ??
          turn.user.observedAt
        const turnBody = antigravityImportedTurnBody({
          providerSessionId,
          userRecordId: turn.user.recordId,
          userItemId: agentJournalItemKey(userIdentity),
          ...(turn.user.observedAt !== undefined ? { startedAt: turn.user.observedAt } : {}),
          ...(completedAt !== undefined ? { completedAt } : {})
        })
        entries.push({
          mutation: {
            kind: 'item',
            identity: turnIdentity,
            body: turnBody,
            turnScope: AGENT_JOURNAL_THREAD_SCOPE,
            ownerFence: 0,
            ...(turn.user.observedAt !== undefined ? { observedAt: turn.user.observedAt } : {})
          }
        })
        directAssistantScope = { kind: 'turn', turnItemId: agentJournalItemKey(turnIdentity) }
      }
    }
    for (const step of turn.assistants) {
      entries.push({
        mutation: {
          kind: 'item',
          identity: {
            provider: 'legacy',
            agent: 'antigravity',
            sessionId: providerSessionId,
            recordId: step.recordId
          },
          body: step.body,
          turnScope: step.afterSystemMessage ? AGENT_JOURNAL_THREAD_SCOPE : directAssistantScope,
          ownerFence: 0,
          ...(step.observedAt !== undefined ? { observedAt: step.observedAt } : {})
        },
        bodyDigest: step.bodyDigest
      })
    }
  }
  return entries
}

type StreamingTurn = {
  userRecordId: string
  userItemId: string
  startedAt: number | undefined
  turnItemId: string | null
}

const stepIdOf = ({ identity }: JournalReplacementItem): string =>
  identity.provider === 'legacy' ? identity.recordId : agentJournalItemKey(identity)

/** Streams CLI-adopted Antigravity steps directly into one bounded newest-item window with turn records. */
export function createAntigravityImportCollector(providerSessionId: string, retainedBytes: number) {
  const window = createNewestItemWindow(retainedBytes)
  let currentTurn: StreamingTurn | null = null
  let sawSystemMessage = false
  let turnStepKeys = new Map<string, string[]>()
  /** Discarded attempts of this turn that no later reply has replaced yet. */
  let unansweredAttempts: string[] = []

  const pushStep = (item: JournalReplacementItem): void => {
    const stepId = stepIdOf(item)
    const windowKey = window.push(item)
    const snapshots = turnStepKeys.get(stepId)
    if (snapshots) {
      snapshots.push(windowKey)
    } else {
      turnStepKeys.set(stepId, [windowKey])
    }
  }
  const addReply = (item: JournalReplacementItem): void => {
    if (!currentTurn || sawSystemMessage) {
      pushStep({ ...item, turnScope: AGENT_JOURNAL_THREAD_SCOPE })
      return
    }
    if (currentTurn.turnItemId === null) {
      const turnIdentity = antigravityImportedTurnIdentity(
        providerSessionId,
        currentTurn.userRecordId
      )
      const turnItemId = agentJournalItemKey(turnIdentity)
      currentTurn.turnItemId = turnItemId
      const completedAt = item.observedAt ?? currentTurn.startedAt
      window.push({
        identity: turnIdentity,
        body: antigravityImportedTurnBody({
          providerSessionId,
          userRecordId: currentTurn.userRecordId,
          userItemId: currentTurn.userItemId,
          ...(currentTurn.startedAt !== undefined ? { startedAt: currentTurn.startedAt } : {}),
          ...(completedAt !== undefined ? { completedAt } : {})
        }),
        ownerFence: 0,
        turnScope: AGENT_JOURNAL_THREAD_SCOPE,
        ...(currentTurn.startedAt !== undefined ? { observedAt: currentTurn.startedAt } : {})
      })
    }
    pushStep({ ...item, turnScope: { kind: 'turn', turnItemId: currentTurn.turnItemId } })
  }

  return {
    recordSystemMessage(): void {
      sawSystemMessage = true
      unansweredAttempts = []
    },
    recordDiscardedAttempt(item: JournalReplacementItem): void {
      addReply(item)
      unansweredAttempts.push(stepIdOf(item))
    },
    recordItem(item: JournalReplacementItem): void {
      if (item.body.kind === 'message' && item.body.role === 'user') {
        sawSystemMessage = false
        turnStepKeys = new Map()
        unansweredAttempts = []
        currentTurn =
          item.identity.provider === 'legacy'
            ? {
                userRecordId: item.identity.recordId,
                userItemId: agentJournalItemKey(item.identity),
                startedAt: item.observedAt,
                turnItemId: null
              }
            : null
        window.push({ ...item, turnScope: AGENT_JOURNAL_THREAD_SCOPE })
        return
      }
      for (const stepId of unansweredAttempts) {
        turnStepKeys.get(stepId)?.forEach(window.remove)
        turnStepKeys.delete(stepId)
      }
      unansweredAttempts = []
      addReply(item)
    },
    items(): JournalReplacementItem[] {
      const seenUserIds = new Set<string>()
      const keptTurnIndex = new Map<string, number>()
      const turnLastObservedAt = new Map<string, number>()
      const output: JournalReplacementItem[] = []
      for (const item of window.items()) {
        if (item.body.kind === 'message' && item.body.role === 'user') {
          seenUserIds.add(agentJournalItemKey(item.identity))
          output.push(item)
          continue
        }
        if (item.body.kind === 'turn') {
          if (item.body.userItemId && seenUserIds.has(item.body.userItemId)) {
            keptTurnIndex.set(agentJournalItemKey(item.identity), output.length)
            output.push(item)
          }
          continue
        }
        if (item.turnScope?.kind === 'turn') {
          const turnItemId = item.turnScope.turnItemId
          if (!keptTurnIndex.has(turnItemId)) {
            output.push({ ...item, turnScope: AGENT_JOURNAL_THREAD_SCOPE })
            continue
          }
          if (item.observedAt !== undefined) {
            turnLastObservedAt.set(turnItemId, item.observedAt)
          }
        }
        output.push(item)
      }
      for (const [turnItemId, lastObservedAt] of turnLastObservedAt) {
        const index = keptTurnIndex.get(turnItemId)
        if (index === undefined) {
          continue
        }
        const turnItem = output[index]!
        if (turnItem.body.kind !== 'turn' || turnItem.body.completedAt === undefined) {
          continue
        }
        const nextCompletedAt = clampCompletedAt(turnItem.body.startedAt, lastObservedAt)
        if (nextCompletedAt !== undefined && nextCompletedAt !== turnItem.body.completedAt) {
          output[index] = {
            ...turnItem,
            body: { ...turnItem.body, completedAt: nextCompletedAt }
          }
        }
      }
      return output
    }
  }
}
