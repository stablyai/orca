import { describe, expect, it } from 'vitest'
import { agentSessionFailureWords } from '../../../../../../shared/agent-session/failures/agent-session-failure-words'
import { agentJournalSubmissionKey } from '../../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalStatusItem,
  AgentJournalTurnLifecycle
} from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalCardSubmission } from '../../../../../../shared/agent-session/requests/agent-session-queued-submission'
import { structuredAgentSessionStatusBlock } from '../../../../../../shared/agent-session/view/structured-agent-session-status-block'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import {
  latestNativeChatTurnItemIdSinceSend,
  latestUnresolvedNativeChatUsageLimitCut
} from '../../../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { nativeChatTranscriptUsageLimitTurnItemId } from '../../usage/native-chat-usage-limit-dock-state'
import { buildNativeChatTranscriptSlots } from './native-chat-transcript-slots'
import { nativeChatUsageLimitNoticeDraws } from './native-chat-usage-limit-notice-row'

let sequence = 0
const item = (
  itemId: string,
  body: AgentJournalRenderItem['body'],
  turnItemId?: string
): AgentJournalRenderItem => ({
  itemId,
  revision: 1,
  sequence: (sequence += 1),
  observedAt: sequence,
  ...(turnItemId ? { turnScope: { kind: 'turn' as const, turnItemId } } : {}),
  body
})
const ask = (itemId: string, command?: string): AgentJournalRenderItem =>
  item(itemId, {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: command ? `/${command}` : 'Fix the build.' }],
    ...(command ? { command: { name: command } } : {})
  })
const turn = (
  itemId: string,
  userItemId: string,
  outcome: AgentJournalTurnLifecycle['outcome']
): AgentJournalRenderItem =>
  item(itemId, {
    kind: 'turn',
    turnId: itemId,
    state: 'completed',
    outcome,
    userItemId,
    completedAt: sequence + 1
  })
const QUOTA_STATUS: AgentJournalStatusItem = {
  kind: 'status',
  tone: 'warning',
  ...agentSessionFailureWords(
    { kind: 'usageLimitReached', usageLimit: { resetsAt: 1_800_000_000_000 } },
    { surface: 'row', agentName: 'Claude' }
  )
}
const quotaRow = (turnItemId: string): AgentJournalRenderItem =>
  item(`${turnItemId}-quota`, QUOTA_STATUS, turnItemId)

/** The transcript as the chat draws it: the journal's own dock and current-turn reads, then the slots. */
function drawnQuotaRows(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalCardSubmission[] = []
): { docked: string | null; drawn: string[] } {
  const usageLimitCut = latestUnresolvedNativeChatUsageLimitCut(items, submissions)
  const transcriptTurn = nativeChatTranscriptUsageLimitTurnItemId({
    usageLimitCut,
    usageLimitTurnItemId: usageLimitCut?.turnItemId ?? null,
    currentTurnItemId: latestNativeChatTurnItemIdSinceSend(items, submissions)
  })
  const messages = items.flatMap((entry): NativeChatMessage[] =>
    entry.body.kind === 'status'
      ? [
          {
            id: entry.itemId,
            role: 'system',
            source: 'transcript',
            timestamp: entry.observedAt,
            blocks: [structuredAgentSessionStatusBlock(entry.body, entry.turnScope, entry.itemId)]
          }
        ]
      : []
  )
  const slots = buildNativeChatTranscriptSlots({
    messages,
    turnKeys: messages.map(() => undefined),
    liveTurnKey: undefined,
    receipts: new Map(),
    turnStatuses: { active: null, completedByTurn: {} },
    turnDiffs: new Map(),
    expandedTurnKeys: new Set(),
    isWorking: false,
    lifecycleWorking: false,
    usageLimitNoticeDraws: nativeChatUsageLimitNoticeDraws(transcriptTurn)
  })
  return {
    docked: usageLimitCut?.turnItemId ?? null,
    drawn: slots.flatMap((slot) =>
      slot.kind === 'message' && slot.drawsMessage ? [slot.message.id] : []
    )
  }
}

describe('pure usage-limit notice rows in the main transcript', () => {
  it('keeps a quota-denied /compact notice, which no dock card says', () => {
    const items = [
      ask('ask-1'),
      turn('turn-1', 'ask-1', 'success'),
      ask('compact', 'compact'),
      turn('turn-2', 'compact', 'failure'),
      quotaRow('turn-2')
    ]
    expect(drawnQuotaRows(items)).toEqual({ docked: null, drawn: ['turn-2-quota'] })
  })

  it('keeps the quota notice of a turn a Stop ended, which no dock card says', () => {
    const items = [ask('ask-1'), turn('turn-1', 'ask-1', 'cancellation'), quotaRow('turn-1')]
    expect(drawnQuotaRows(items)).toEqual({ docked: null, drawn: ['turn-1-quota'] })
  })

  it('leaves the notice the dock card says to the card', () => {
    const items = [ask('ask-1'), turn('turn-1', 'ask-1', 'failure'), quotaRow('turn-1')]
    expect(drawnQuotaRows(items)).toEqual({ docked: 'turn-1', drawn: [] })
  })

  it('draws the /compact notice beside an earlier stop the dock card says', () => {
    const items = [
      ask('ask-1'),
      turn('turn-1', 'ask-1', 'failure'),
      quotaRow('turn-1'),
      ask('compact', 'compact'),
      turn('turn-2', 'compact', 'failure'),
      quotaRow('turn-2')
    ]
    expect(drawnQuotaRows(items)).toEqual({ docked: 'turn-1', drawn: ['turn-2-quota'] })
  })

  it('draws no past notice once the chat moved on', () => {
    const stopped = [ask('ask-1'), turn('turn-1', 'ask-1', 'cancellation'), quotaRow('turn-1')]
    const sent = [...stopped, ask(agentJournalSubmissionKey('next'))]
    expect(drawnQuotaRows(sent)).toEqual({ docked: null, drawn: [] })
    const sending = drawnQuotaRows(sent, [{ clientMessageId: 'next', dispatchState: 'pending' }])
    expect(sending).toEqual({ docked: null, drawn: [] })
    const answered = [...sent, turn('turn-2', agentJournalSubmissionKey('next'), 'success')]
    expect(drawnQuotaRows(answered)).toEqual({ docked: null, drawn: [] })
  })
})
