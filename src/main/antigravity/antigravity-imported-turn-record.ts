// Synthesizes per-turn lifecycle records and turn scopes for imported Antigravity transcript turns.

import type { AgentJournalItemIdentity } from '../../shared/agent-session/journal/agent-session-journal-identity'
import {
  agentJournalItemKey,
  type parseAgentJournalItemKey
} from '../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalTurnItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnScope } from '../../shared/agent-session/journal/agent-session-journal-turn-scope'
import { agentJournalTurnBody } from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { JournalReplacementItem } from '../native-chat/agent-session-journal/context-epochs/journal-epoch-replacement'
import type { JournalLifecycleIdentityMutationInput } from '../native-chat/agent-session-journal/writing/journal-lifecycle-mutation'
import { providerTimelineKeyPart } from '../native-chat/agent-session-timeline/provider-timeline-identity'
import { digestAntigravityText } from './antigravity-transcript-prompt-digests'
import type { AntigravityTranscriptTurn } from './antigravity-transcript-turn-matching'

export type AntigravityLegacyIdentity = Extract<AgentJournalItemIdentity, { provider: 'legacy' }>

export type AntigravityLegacyItemMutation = Extract<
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

export function antigravityImportedTurnIdentity(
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

export function antigravityImportedTurnBody(input: {
  providerSessionId: string
  userRecordId: string
  userItemId: string
  startedAt?: number
  completedAt?: number
}): AgentJournalTurnItem {
  return agentJournalTurnBody({
    turnId: `p:${providerTimelineKeyPart(input.providerSessionId)}:imported:${input.userRecordId}`,
    state: 'completed',
    userItemId: input.userItemId,
    ...(input.startedAt !== undefined ? { startedAt: input.startedAt } : {}),
    ...(input.completedAt !== undefined ? { completedAt: input.completedAt } : {})
  })
}

export function buildAntigravityReconcileInsertMutations(
  providerSessionId: string,
  turns: readonly AntigravityTranscriptTurn[]
): { mutation: AntigravityLegacyItemMutation; bodyDigest: string }[] {
  const entries: { mutation: AntigravityLegacyItemMutation; bodyDigest: string }[] = []
  for (const turn of turns) {
    let assistantScope: AgentJournalTurnScope = AGENT_JOURNAL_THREAD_SCOPE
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
      if (turn.assistants.length > 0) {
        const turnIdentity = antigravityImportedTurnIdentity(providerSessionId, turn.user.recordId)
        const completedAt =
          turn.assistants.findLast((step) => step.observedAt !== undefined)?.observedAt ??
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
          },
          bodyDigest: digestAntigravityText(JSON.stringify(turnBody))
        })
        assistantScope = { kind: 'turn', turnItemId: agentJournalItemKey(turnIdentity) }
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
          turnScope: assistantScope,
          ownerFence: 0,
          ...(step.observedAt !== undefined ? { observedAt: step.observedAt } : {})
        },
        bodyDigest: step.bodyDigest
      })
    }
  }
  return entries
}

export function groupAntigravityReplacementItemsByTurn(
  providerSessionId: string,
  items: readonly JournalReplacementItem[]
): JournalReplacementItem[] {
  const grouped: { user: JournalReplacementItem | null; replies: JournalReplacementItem[] }[] = []
  let current: { user: JournalReplacementItem | null; replies: JournalReplacementItem[] } | null =
    null
  for (const item of items) {
    if (item.body.kind === 'message' && item.body.role === 'user') {
      current = { user: item, replies: [] }
      grouped.push(current)
      continue
    }
    if (!current) {
      current = { user: null, replies: [] }
      grouped.push(current)
    }
    current.replies.push(item)
  }
  const output: JournalReplacementItem[] = []
  for (const group of grouped) {
    if (group.user === null) {
      for (const reply of group.replies) {
        output.push({ ...reply, turnScope: AGENT_JOURNAL_THREAD_SCOPE })
      }
      continue
    }
    if (group.replies.length === 0 || group.user.identity.provider !== 'legacy') {
      output.push({ ...group.user, turnScope: AGENT_JOURNAL_THREAD_SCOPE })
      for (const reply of group.replies) {
        output.push({ ...reply, turnScope: AGENT_JOURNAL_THREAD_SCOPE })
      }
      continue
    }
    const turnIdentity = antigravityImportedTurnIdentity(
      providerSessionId,
      group.user.identity.recordId
    )
    const turnItemId = agentJournalItemKey(turnIdentity)
    const startedAt = group.user.observedAt
    const completedAt =
      group.replies.findLast((item) => item.observedAt !== undefined)?.observedAt ?? startedAt
    output.push({ ...group.user, turnScope: AGENT_JOURNAL_THREAD_SCOPE })
    output.push({
      identity: turnIdentity,
      body: antigravityImportedTurnBody({
        providerSessionId,
        userRecordId: group.user.identity.recordId,
        userItemId: agentJournalItemKey(group.user.identity),
        ...(startedAt !== undefined ? { startedAt } : {}),
        ...(completedAt !== undefined ? { completedAt } : {})
      }),
      ownerFence: 0,
      turnScope: AGENT_JOURNAL_THREAD_SCOPE,
      ...(startedAt !== undefined ? { observedAt: startedAt } : {})
    })
    for (const reply of group.replies) {
      output.push({ ...reply, turnScope: { kind: 'turn', turnItemId } })
    }
  }
  return output
}
