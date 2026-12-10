// @vitest-environment happy-dom
import { act, cleanup, render, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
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
import { nativeChatSlotCopyText } from '../../messages/actions/native-chat-message-copy-text'
import { NativeChatNoticeRow } from '../../messages/notices/NativeChatNoticeRow'
import {
  NativeChatOrcaStopContext,
  type NativeChatOrcaStopView
} from '../../messages/notices/native-chat-orca-stop-context'
import {
  NativeChatAntigravityAuthContext,
  type NativeChatAntigravityAuth
} from '../../antigravity-auth/native-chat-antigravity-auth'
import { NativeChatNoticeAuthRecovery } from '../../antigravity-auth/NativeChatAntigravityAuthRecovery'
import { NativeChatUsageLimitCard } from '../../usage/NativeChatUsageLimitCard'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useNativeChatTranscriptSlots } from './use-native-chat-transcript-slots'
import { nativeChatUsageLimitNoticeBlock } from './native-chat-usage-limit-notice-row'

afterEach(cleanup)

let sequence = 0
const item = (
  itemId: string,
  body: AgentJournalRenderItem['body'],
  turnItemId?: string
): AgentJournalRenderItem => {
  const entry: AgentJournalRenderItem = {
    itemId,
    revision: 1,
    sequence: (sequence += 1),
    observedAt: sequence,
    body
  }
  if (turnItemId) {
    entry.turnScope = { kind: 'turn', turnItemId }
  }
  return entry
}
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
const QUOTA_SENTENCE = 'Claude hit its usage limit.'
const QUOTA_DETAIL = 'Weekly limit reached for this account.'
const QUOTA_STATUS: AgentJournalStatusItem = {
  kind: 'status',
  tone: 'warning',
  ...agentSessionFailureWords(
    {
      kind: 'usageLimitReached',
      usageLimit: { resetsAt: 1_800_000_000_000 },
      detail: { text: QUOTA_DETAIL, audience: 'person' }
    },
    { surface: 'row', agentName: 'Claude' }
  )
}
const quotaRow = (turnItemId: string): AgentJournalRenderItem =>
  item(`${turnItemId}-quota`, QUOTA_STATUS, turnItemId)

/** The chat's stop view as its continuation reads the journal: the dock's cut and the current turn. */
function stopView(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalCardSubmission[],
  override?: Partial<NativeChatOrcaStopView>
): NativeChatOrcaStopView {
  const usageLimitCut = latestUnresolvedNativeChatUsageLimitCut(items, submissions)
  return {
    hostLabel: null,
    remoteHost: false,
    continueAvailable: false,
    offeredTurnItemId: null,
    continueNow: () => {},
    usageLimitCut,
    usageLimitTurnItemId: usageLimitCut?.turnItemId ?? null,
    currentTurnItemId: latestNativeChatTurnItemIdSinceSend(items, submissions),
    continueUsageLimit: () => {},
    ...override
  }
}

/** Each quota row the transcript draws, with its rendered row and its Copy message text. */
function transcript(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalCardSubmission[] = []
): { docked: string | null; rows: { id: string; shown: string; copied: string | null }[] } {
  const view = stopView(items, submissions)
  const wrapper = ({ children }: { children: ReactNode }) => (
    <NativeChatOrcaStopContext.Provider value={view}>{children}</NativeChatOrcaStopContext.Provider>
  )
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
  // One input for every render, as a mounted transcript passes it.
  const input = {
    transcriptKey: 'usage-limit-notice',
    messages,
    turnKeys: messages.map(() => undefined),
    liveTurnKey: undefined,
    receipts: new Map(),
    turnStatuses: { active: null, completedByTurn: {} },
    turnDiffs: new Map(),
    isWorking: false,
    lifecycleWorking: false,
    line: { tailRow: null, thinking: false } as const
  }
  const { result } = renderHook(() => useNativeChatTranscriptSlots(input), { wrapper })
  const { slots } = result.current
  const rows = slots.flatMap((slot) => {
    const block =
      slot.kind === 'message' && slot.drawsMessage
        ? nativeChatUsageLimitNoticeBlock(slot.message)
        : null
    if (slot.kind !== 'message' || block === null) {
      return []
    }
    const { container } = render(
      <NativeChatNoticeRow block={block} messageId={slot.message.id} />,
      { wrapper }
    )
    const marked = container.querySelector(`[data-native-chat-message-id="${slot.message.id}"]`)
    return [
      {
        id: slot.message.id,
        shown: marked?.textContent ?? '',
        copied: nativeChatSlotCopyText(slots, slot.message.id)
      }
    ]
  })
  return { docked: view.usageLimitCut?.turnItemId ?? null, rows }
}

const shown = (id: string) => ({
  id,
  shown: expect.stringContaining(QUOTA_SENTENCE),
  copied: `${QUOTA_SENTENCE}\n\n${QUOTA_DETAIL}`
})

describe('pure usage-limit notice rows in the main transcript', () => {
  it('keeps a quota-denied /compact notice, which no dock card says, with its Copy', () => {
    const items = [
      ask('ask-1'),
      turn('turn-1', 'ask-1', 'success'),
      ask('compact', 'compact'),
      turn('turn-2', 'compact', 'failure'),
      quotaRow('turn-2')
    ]
    expect(transcript(items)).toEqual({ docked: null, rows: [shown('turn-2-quota')] })
  })

  it('keeps the quota notice of a turn a Stop ended, which no dock card says', () => {
    const items = [ask('ask-1'), turn('turn-1', 'ask-1', 'cancellation'), quotaRow('turn-1')]
    expect(transcript(items)).toEqual({ docked: null, rows: [shown('turn-1-quota')] })
  })

  it('leaves the notice the dock card says to the card, and draws the /compact one beside it', () => {
    const docked = [ask('ask-1'), turn('turn-1', 'ask-1', 'failure'), quotaRow('turn-1')]
    expect(transcript(docked)).toEqual({ docked: 'turn-1', rows: [] })
    const compacted = [
      ...docked,
      ask('compact', 'compact'),
      turn('turn-2', 'compact', 'failure'),
      quotaRow('turn-2')
    ]
    expect(transcript(compacted)).toEqual({ docked: 'turn-1', rows: [shown('turn-2-quota')] })
  })

  it('draws no past notice once a send or command follows, until the card takes the send back', () => {
    const stopped = [ask('ask-1'), turn('turn-1', 'ask-1', 'cancellation'), quotaRow('turn-1')]
    const sent = [...stopped, ask(agentJournalSubmissionKey('next'))]
    const pending: AgentJournalCardSubmission = {
      clientMessageId: 'next',
      dispatchState: 'pending'
    }
    expect(transcript(sent, [pending])).toEqual({ docked: null, rows: [] })
    expect(transcript(sent)).toEqual({ docked: null, rows: [] })
    const answered = [...sent, turn('turn-2', agentJournalSubmissionKey('next'), 'success')]
    expect(transcript(answered)).toEqual({ docked: null, rows: [] })
    const returned: AgentJournalCardSubmission = {
      clientMessageId: 'next',
      dispatchState: 'rejected',
      queuedMessageId: 'q'
    }
    expect(transcript(sent, [returned])).toEqual({ docked: null, rows: [shown('turn-1-quota')] })
    // A command the host refused before it opened a turn still moves the chat on.
    expect(transcript([...stopped, ask('compact', 'compact')])).toEqual({ docked: null, rows: [] })
  })

  it('hides Antigravity usage-limit recovery once auth moves off the exhausted account or a turn follows', () => {
    const FUTURE_RESET = 2_000_000_000_000
    const PAST_SWITCH = 1_000_000_000_000
    const agyQuota: AgentJournalStatusItem = {
      kind: 'status',
      tone: 'warning',
      ...agentSessionFailureWords(
        {
          kind: 'usageLimitReached',
          usageLimit: { resetsAt: FUTURE_RESET },
          detail: {
            text: 'Individual quota reached. Please upgrade your subscription.',
            audience: 'person'
          }
        },
        { surface: 'row', agentName: 'Antigravity' }
      )
    }
    const items = [
      ask('ask-ag-1'),
      turn('turn-ag-1', 'ask-ag-1', 'failure'),
      item('turn-ag-1-quota', agyQuota, 'turn-ag-1')
    ]
    const makeAuth = (method: 'oauth-personal' | 'agent-platform'): NativeChatAntigravityAuth => ({
      host: { kind: 'local' },
      ownLogin: true,
      keyAndAdc: true,
      switching: null,
      switchTo: () => {},
      signInWithGoogle: () => {},
      openSettings: () => {},
      refresh: () => {},
      detection: {
        method,
        googleSignIn: { personal: true, business: false },
        apiKey: { available: false, source: null },
        adc: { available: true, project: 'stably-gemini' },
        liveChats: 1
      }
    })
    const countRecovery = (
      method: 'oauth-personal' | 'agent-platform',
      overrideView: Partial<NativeChatOrcaStopView> = {},
      entries: readonly AgentJournalRenderItem[] = items
    ) => {
      const auth = makeAuth(method)
      const view = stopView(entries, [], overrideView)
      const wrapper = ({ children }: { children: ReactNode }) => (
        <NativeChatAntigravityAuthContext.Provider value={auth}>
          <NativeChatOrcaStopContext.Provider value={view}>
            {children}
          </NativeChatOrcaStopContext.Provider>
        </NativeChatAntigravityAuthContext.Provider>
      )
      const messages = entries.flatMap((entry): NativeChatMessage[] =>
        entry.body.kind === 'status'
          ? [
              {
                id: entry.itemId,
                role: 'system',
                source: 'transcript',
                timestamp: entry.observedAt,
                blocks: [
                  structuredAgentSessionStatusBlock(entry.body, entry.turnScope, entry.itemId)
                ]
              }
            ]
          : []
      )
      // One input for every render, as a mounted transcript passes it.
      const input = {
        transcriptKey: 'antigravity-recovery',
        agentName: 'Antigravity',
        messages,
        turnKeys: messages.map(() => undefined),
        liveTurnKey: undefined,
        receipts: new Map(),
        turnStatuses: { active: null, completedByTurn: {} },
        turnDiffs: new Map(),
        isWorking: false,
        lifecycleWorking: false,
        line: { tailRow: null, thinking: false } as const
      }
      const { result } = renderHook(() => useNativeChatTranscriptSlots(input), { wrapper })
      return result.current.slots.filter((slot) => slot.kind === 'message' && slot.drawsMessage)
        .length
    }

    // Active Google quota stop offers gcloud recovery.
    expect(countRecovery('oauth-personal')).toBe(1)
    // Switching to gcloud outlives the Google quota failure instead of suggesting Google back.
    expect(countRecovery('agent-platform')).toBe(0)
    // Moving to another saved account frees continueAt <= now and hides the stale recovery offer.
    expect(countRecovery('oauth-personal', { usageLimitContinueAt: PAST_SWITCH })).toBe(0)
    // A subsequent send supersedes the past usage-limit turn.
    expect(countRecovery('oauth-personal', {}, [...items, ask('ask-ag-2')])).toBe(0)
  })

  it('hides Antigravity usage-limit recovery once a slightly future continueAt arrives on the clock', () => {
    vi.useFakeTimers()
    try {
      const BASE = 1_750_000_000_000
      vi.setSystemTime(BASE)
      const FUTURE_RESET = BASE + 24 * 60 * 60_000
      // Remote host clock skew: continueAt lands 2s ahead of the client's local clock.
      const SKEWED_SWITCH = BASE + 2_000
      const agyQuota: AgentJournalStatusItem = {
        kind: 'status',
        tone: 'warning',
        ...agentSessionFailureWords(
          {
            kind: 'usageLimitReached',
            usageLimit: { resetsAt: FUTURE_RESET },
            detail: {
              text: 'Individual quota reached. Please upgrade your subscription.',
              audience: 'person'
            }
          },
          { surface: 'row', agentName: 'Antigravity' }
        )
      }
      const items = [
        ask('ask-ag-clock-1'),
        turn('turn-ag-clock-1', 'ask-ag-clock-1', 'failure'),
        item('turn-ag-clock-1-quota', agyQuota, 'turn-ag-clock-1')
      ]
      const makeClockAuth = (): NativeChatAntigravityAuth => ({
        host: { kind: 'local' },
        ownLogin: true,
        keyAndAdc: true,
        switching: null,
        switchTo: () => {},
        signInWithGoogle: () => {},
        openSettings: () => {},
        refresh: () => {},
        detection: {
          method: 'oauth-personal',
          googleSignIn: { personal: true, business: false },
          apiKey: { available: false, source: null },
          adc: { available: true, project: 'stably-gemini' },
          liveChats: 1
        }
      })
      const auth = makeClockAuth()
      const view = stopView(items, [], { usageLimitContinueAt: SKEWED_SWITCH })
      function ClockWrapper({ children }: { children: ReactNode }) {
        return (
          <NativeChatAntigravityAuthContext.Provider value={auth}>
            <NativeChatOrcaStopContext.Provider value={view}>
              {children}
            </NativeChatOrcaStopContext.Provider>
          </NativeChatAntigravityAuthContext.Provider>
        )
      }
      const messages = items.flatMap((entry): NativeChatMessage[] =>
        entry.body.kind === 'status'
          ? [
              {
                id: entry.itemId,
                role: 'system',
                source: 'transcript',
                timestamp: entry.observedAt,
                blocks: [
                  structuredAgentSessionStatusBlock(entry.body, entry.turnScope, entry.itemId)
                ]
              }
            ]
          : []
      )
      // One input for every render, as a mounted transcript passes it.
      const input = {
        transcriptKey: 'antigravity-continue-clock',
        agentName: 'Antigravity',
        messages,
        turnKeys: messages.map(() => undefined),
        liveTurnKey: undefined,
        receipts: new Map(),
        turnStatuses: { active: null, completedByTurn: {} },
        turnDiffs: new Map(),
        isWorking: false,
        lifecycleWorking: false,
        line: { tailRow: null, thinking: false } as const
      }
      const { result } = renderHook(() => useNativeChatTranscriptSlots(input), {
        wrapper: ClockWrapper
      })
      const visibleCount = () =>
        result.current.slots.filter((slot) => slot.kind === 'message' && slot.drawsMessage).length

      expect(visibleCount()).toBe(1)
      act(() => {
        vi.advanceTimersByTime(2_000)
      })
      expect(visibleCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('transitions both the dock card and transcript recovery prompt when continueAt is freed by an account switch', () => {
    vi.useFakeTimers()
    try {
      const BASE = 1_750_000_000_000
      vi.setSystemTime(BASE)
      const FUTURE_RESET = BASE + 24 * 60 * 60_000
      const agyQuota: AgentJournalStatusItem = {
        kind: 'status',
        tone: 'warning',
        ...agentSessionFailureWords(
          {
            kind: 'usageLimitReached',
            usageLimit: { resetsAt: FUTURE_RESET },
            detail: {
              text: 'Individual quota reached. Please upgrade your subscription.',
              audience: 'person'
            }
          },
          { surface: 'row', agentName: 'Antigravity' }
        )
      }
      const items = [
        ask('ask-ag-ui-1'),
        turn('turn-ag-ui-1', 'ask-ag-ui-1', 'failure'),
        item('turn-ag-ui-1-quota', agyQuota, 'turn-ag-ui-1')
      ]
      const block = structuredAgentSessionStatusBlock(
        agyQuota,
        { kind: 'turn', turnItemId: 'turn-ag-ui-1' },
        'turn-ag-ui-1-quota'
      )
      const makeUiAuth = (): NativeChatAntigravityAuth => ({
        host: { kind: 'local' },
        ownLogin: true,
        keyAndAdc: true,
        switching: null,
        switchTo: () => {},
        signInWithGoogle: () => {},
        openSettings: () => {},
        refresh: () => {},
        detection: {
          method: 'oauth-personal',
          googleSignIn: { personal: true, business: false },
          apiKey: { available: true, source: 'environment' },
          adc: { available: false, project: null },
          liveChats: 1
        }
      })
      const auth = makeUiAuth()
      const blockedView = stopView(items, [], { usageLimitContinueAt: FUTURE_RESET })
      const freedView = stopView(items, [], { usageLimitContinueAt: BASE })
      const renderPair = (view: NativeChatOrcaStopView) => (
        <TooltipProvider>
          <NativeChatAntigravityAuthContext.Provider value={auth}>
            <NativeChatOrcaStopContext.Provider value={view}>
              <NativeChatNoticeAuthRecovery block={block} agentName="Antigravity" standalone />
              <NativeChatUsageLimitCard
                block={block}
                failure={block.failure!}
                agentName="Antigravity"
                onSummary={() => {}}
              />
            </NativeChatOrcaStopContext.Provider>
          </NativeChatAntigravityAuthContext.Provider>
        </TooltipProvider>
      )

      const { container, rerender } = render(renderPair(blockedView))
      expect(container.textContent).toContain('Antigravity limit hit')
      expect(container.textContent).toContain('This sign-in reached its usage limit.')

      rerender(renderPair(freedView))
      expect(container.textContent).toContain('Antigravity can continue now')
      expect(container.textContent).toContain('Continue')
      expect(container.textContent).not.toContain('Antigravity limit hit')
      expect(container.textContent).not.toContain('This sign-in reached its usage limit.')
    } finally {
      vi.useRealTimers()
    }
  })
})
