// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { i18n } from '@/i18n/i18n'
import deCatalog from '@/i18n/locales/de.json'
import type { AgentSessionStatusEvent } from '../../../../../shared/agent-session/agent-session-wire'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import { NativeChatInSubagentSheet } from '../subagents/native-chat-subagent-sheet-context'
import { NativeChatNoticeRow } from '../messages/notices/NativeChatNoticeRow'
import { useNativeChatDockJoinedCard } from '../pane/dock/native-chat-dock-joined-card'
import type { NativeChatStructuredComposerTransport } from '../composer/submit/native-chat-structured-composer-transport'
import { useNativeChatInterruptedContinuation } from './NativeChatInterruptedContinue'
import { NativeChatUsageLimitActionsProvider } from './NativeChatUsageLimitActions'
import { NativeChatUsageLimitCard } from './NativeChatUsageLimitCard'
import { NativeChatOrcaStopContext } from '../messages/notices/native-chat-orca-stop-context'

const statusListeners = new Set<(event: AgentSessionStatusEvent) => void>()
const callStructuredAgentSessionMock = vi.fn().mockResolvedValue({})

vi.mock('@/runtime/native-chat/requests/structured-agent-session-subscriptions', () => ({
  subscribeStructuredAgentSessionStatus: (
    _target: unknown,
    onEvent: (event: AgentSessionStatusEvent) => void
  ) => {
    statusListeners.add(onEvent)
    return Promise.resolve({
      unsubscribe: () => {
        statusListeners.delete(onEvent)
      }
    })
  }
}))

vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: (...args: unknown[]) => callStructuredAgentSessionMock(...args)
}))

vi.mock('@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability', () => ({
  useStructuredAgentSessionHostCapabilityState: () => 'supported'
}))

vi.mock('@/hooks/theme/usePrefersReducedMotion', () => ({
  usePrefersReducedMotion: () => true
}))

vi.mock('@/components/native-chat-recovery/offers/native-chat-restart-runtimes', () => ({
  useNativeChatTargetRestartResuming: () => []
}))

vi.mock('@/components/native-chat-recovery/offers/native-chat-launch-resume-decision', () => ({
  useNativeChatLaunchResumePending: () => false
}))

function emitStatusSnapshot(event: AgentSessionStatusEvent): void {
  act(() => {
    for (const listener of statusListeners) {
      listener(event)
    }
  })
}

function ComposerSlot(): React.JSX.Element {
  const joined = useNativeChatDockJoinedCard('composer')
  return (
    <div data-testid="composer-slot">
      {joined}
      <textarea data-native-chat-prompt-editor="true" aria-label="Composer" />
    </div>
  )
}

type ContinuationPending = Parameters<typeof useNativeChatInterruptedContinuation>[0]['pending']

const NO_PENDING: ContinuationPending = []
// Fixed local wall clock so relative formatting and past/future checks are deterministic.
const FIXED_NOW = new Date(2026, 4, 15, 10, 0, 0, 0).getTime()
const FUTURE_LOCAL_1430 = new Date(2026, 4, 17, 14, 30, 0, 0).getTime()

function ProductionUsageLimitHarness({
  sessionId,
  epoch,
  journalItems,
  submissions,
  messages,
  pending = NO_PENDING,
  onSend
}: {
  sessionId: string
  epoch: string
  journalItems: readonly AgentJournalRenderItem[]
  submissions: readonly AgentJournalSubmission[]
  messages: readonly NativeChatMessage[]
  pending?: ContinuationPending
  onSend: NativeChatStructuredComposerTransport['send']
}): React.JSX.Element {
  const rootRef = useRef<HTMLDivElement>(null)
  const questionRef = useRef<HTMLTextAreaElement>(null)
  const target = { kind: 'local' as const }
  const transport: NativeChatStructuredComposerTransport = {
    capturePresentation: () => () => true,
    send: onSend,
    sendOut: false,
    sendBlockedReason: undefined,
    dispatchCommand: async () => ({ handled: false, accepted: false, error: null }),
    optionsSurface: {
      getSnapshot: () => [],
      setOption: async () => ({ snapshot: [] }),
      invokeAction: async () => ({ snapshot: [] }),
      subscribe: () => () => {}
    },
    optionSnapshot: [],
    onError: () => {},
    runtime: 'local',
    sessionId,
    runtimeEnvironmentId: null
  }
  const continuation = useNativeChatInterruptedContinuation({
    target,
    agent: 'codex',
    sessionId,
    journalItems,
    submissions,
    isWorking: false,
    reportComposerError: () => {},
    focusComposer: () => {},
    transport,
    pending
  })
  return (
    <TooltipProvider>
      <div ref={rootRef}>
        <NativeChatUsageLimitActionsProvider
          pane={{
            target,
            agent: 'codex',
            sessionId,
            tabId: 'tab-1',
            groupId: 'group-1',
            isVisible: true,
            isFocusedGroup: true
          }}
          directory={{
            worktreeId: 'wt-1',
            worktreePath: '/repo',
            runtimeEnvironmentId: null
          }}
          view={continuation.view}
          recovery={{
            readCurrent: true,
            canSwitchAccount: false,
            epoch,
            messages
          }}
          dock={{
            shown: true,
            composerShown: true,
            answerablePrompt: false,
            rootRef,
            questionAnswerInputRef: questionRef,
            focusComposer: () => {}
          }}
        >
          <ComposerSlot />
        </NativeChatUsageLimitActionsProvider>
      </div>
    </TooltipProvider>
  )
}

describe('usage-limit joined dock card production path', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(FIXED_NOW)
    statusListeners.clear()
    callStructuredAgentSessionMock.mockClear()
  })

  afterEach(async () => {
    cleanup()
    vi.useRealTimers()
    if (i18n.language !== 'en') {
      await act(async () => {
        await i18n.changeLanguage('en')
      })
    }
  })

  it('retains published schedule, moved quota-limited account, and disabled handoff/cancel across pending/unknown sends without duplicate sends, then clears on accepted or session switch', () => {
    const now = FIXED_NOW
    // Original provider reset already passed, while the moved-to account is still out of quota.
    // If unresolvedUsageLimitCut stops feeding useNativeChatUsageLimitAutoContinue during a pending
    // send, continueAt disappears and the card falsely flips to "Codex is back".
    const originalResetAt = now - 60_000
    const movedAccountResetAt = now + 2 * 60 * 60_000
    const failure = {
      kind: 'usageLimitReached' as const,
      usageLimit: { window: 'session' as const, resetsAt: originalResetAt }
    }
    const baseItems: AgentJournalRenderItem[] = [
      {
        itemId: 'turn-1',
        revision: 1,
        sequence: 1,
        observedAt: now - 120_000,
        body: {
          kind: 'turn',
          turnId: 'turn-1',
          state: 'completed',
          outcome: 'failure',
          completedAt: now - 110_000
        }
      },
      {
        itemId: 'turn-1-status',
        revision: 1,
        sequence: 2,
        observedAt: now - 110_000,
        turnScope: { kind: 'turn', turnItemId: 'turn-1' },
        body: {
          kind: 'status',
          tone: 'warning',
          ...agentSessionFailureWords(failure, { surface: 'row', agentName: 'Codex' })
        }
      }
    ]
    const messages: NativeChatMessage[] = [
      {
        id: 'turn-1-status',
        role: 'system',
        blocks: [
          {
            type: 'text',
            tone: 'warning',
            text: 'Codex hit its session limit.',
            usageLimitTurnItemId: 'turn-1',
            failure
          }
        ],
        timestamp: now - 110_000,
        source: 'transcript'
      }
    ]
    const onSend = vi.fn().mockReturnValue(true)

    const { rerender, container } = render(
      <ProductionUsageLimitHarness
        sessionId="sess-1"
        epoch="epoch-1"
        journalItems={baseItems}
        submissions={[]}
        messages={messages}
        onSend={onSend}
      />
    )

    // Publish real schedule + moved quota-limited account through the status feed.
    emitStatusSnapshot({
      type: 'snapshot',
      sessions: [
        {
          sessionId: 'sess-1',
          workspaceId: 'wt-1',
          agent: 'codex',
          status: null,
          latestPrompt: '',
          updatedAt: now,
          usageLimitContinue: {
            turnItemId: 'turn-1',
            resetsAt: originalResetAt,
            continueAt: movedAccountResetAt,
            limitedAccount: 'personal@example.com',
            state: 'scheduled'
          }
        }
      ]
    })

    const card = container.querySelector('[data-native-chat-usage-card]')
    expect(card).not.toBeNull()
    expect(card?.textContent).toContain('Codex limit hit')
    expect(card?.textContent).toContain('personal@example.com')
    const activeClock = container.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')
    expect(activeClock).not.toBeNull()
    expect(activeClock?.getAttribute('aria-disabled')).toBeNull()

    // Transition to pending submission (write-ahead user row + pending submission + sending phase).
    const pendingRow: AgentJournalRenderItem = {
      itemId: agentJournalSubmissionKey('sub-1'),
      revision: 1,
      sequence: 3,
      observedAt: now,
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Continue where you left off.' }]
      }
    }
    const pendingSubmission: AgentJournalSubmission = {
      clientMessageId: 'sub-1',
      fence: 1,
      payloadFingerprint: 'fp-1',
      dispatchState: 'pending',
      providerItemId: null,
      reason: null,
      submittedAt: now,
      resolvedAt: null
    }
    rerender(
      <ProductionUsageLimitHarness
        sessionId="sess-1"
        epoch="epoch-1"
        journalItems={[...baseItems, pendingRow]}
        submissions={[pendingSubmission]}
        messages={messages}
        pending={[{ phase: 'sending' }]}
        onSend={onSend}
      />
    )

    // Card stays visible with moved account and scheduled clock preserved (NOT "Codex is back").
    const pendingCard = container.querySelector('[data-native-chat-usage-card]')
    expect(pendingCard).not.toBeNull()
    expect(pendingCard?.textContent).toContain('Codex limit hit')
    expect(pendingCard?.textContent).not.toContain('Codex is back')
    expect(pendingCard?.textContent).toContain('personal@example.com')

    // Pressed clock is disabled while send is in flight; clicking it fires no cancel RPC.
    const disabledClock = container.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')
    expect(disabledClock?.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(disabledClock!)
    expect(callStructuredAgentSessionMock).not.toHaveBeenCalled()

    // Hand off remains present in More actions, disabled (not removed).
    const moreButton = screen.getByRole('button', { name: 'More actions' })
    fireEvent.pointerDown(moreButton, { button: 0 })
    const handOffItem = screen.getByRole('menuitem', { name: 'Hand off to agent' })
    expect(handOffItem.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(handOffItem)
    expect(onSend).not.toHaveBeenCalled()

    // Transition to unknown (unconfirmed) dispatch: card and metadata remain intact.
    rerender(
      <ProductionUsageLimitHarness
        sessionId="sess-1"
        epoch="epoch-1"
        journalItems={[...baseItems, pendingRow]}
        submissions={[{ ...pendingSubmission, dispatchState: 'unknown' }]}
        messages={messages}
        pending={[]}
        onSend={onSend}
      />
    )
    expect(container.querySelector('[data-native-chat-usage-card]')?.textContent).toContain(
      'personal@example.com'
    )

    // Accepted dispatch confirms continuation and clears the card immediately (reduced motion).
    rerender(
      <ProductionUsageLimitHarness
        sessionId="sess-1"
        epoch="epoch-1"
        journalItems={[...baseItems, pendingRow]}
        submissions={[{ ...pendingSubmission, dispatchState: 'accepted', resolvedAt: now + 500 }]}
        messages={messages}
        pending={[]}
        onSend={onSend}
      />
    )
    expect(container.querySelector('[data-native-chat-usage-card]')).toBeNull()

    // Session switch clears an active stop immediately with no cross-session bleed.
    rerender(
      <ProductionUsageLimitHarness
        sessionId="sess-1"
        epoch="epoch-1"
        journalItems={baseItems}
        submissions={[]}
        messages={messages}
        onSend={onSend}
      />
    )
    expect(container.querySelector('[data-native-chat-usage-card]')).not.toBeNull()
    rerender(
      <ProductionUsageLimitHarness
        sessionId="sess-2"
        epoch="epoch-1"
        journalItems={[]}
        submissions={[]}
        messages={[]}
        onSend={onSend}
      />
    )
    expect(container.querySelector('[data-native-chat-usage-card]')).toBeNull()
  })

  it('formats screen-reader timestamps in the exact locale of each status key for fallback locales and omits cancel instructions when non-actionable', async () => {
    if (!i18n.hasResourceBundle('de', 'translation')) {
      i18n.addResourceBundle('de', 'translation', deCatalog, false, false)
    }
    await act(async () => {
      await i18n.changeLanguage('de')
    })

    // Pick a time 2 days from FIXED_NOW at 14:30 local so en ("PM") and de ("14:30") are distinct.
    const futureMs = FUTURE_LOCAL_1430
    const summaries: string[] = []

    const makeStopView = (turnItemId: string | null) => ({
      hostLabel: null,
      remoteHost: false,
      continueAvailable: false,
      offeredTurnItemId: null,
      continueNow: () => {},
      usageLimitTurnItemId: turnItemId,
      usageLimitAutoContinue: { kind: 'scheduled' as const, resetsAt: futureMs, cancel: () => {} },
      continueUsageLimit: () => {}
    })
    const activeStopView = makeStopView('turn-1')
    const inactiveStopView = makeStopView(null)

    // 1) Unknown reset + scheduled auto-continue: statusUnknownAuto is missing in de -> English fallback
    //    sentence MUST receive English-formatted time (with PM), not German 24h time.
    const unknownFailure = { kind: 'usageLimitReached' as const }
    const { rerender } = render(
      <TooltipProvider>
        <NativeChatOrcaStopContext.Provider value={activeStopView}>
          <NativeChatUsageLimitCard
            block={{ type: 'text', tone: 'warning', text: 'Codex hit its limit.' }}
            failure={unknownFailure}
            agentName="Codex"
            onSummary={(summary) => summaries.push(summary)}
          />
        </NativeChatOrcaStopContext.Provider>
      </TooltipProvider>
    )
    const unknownSummary = summaries.at(-1) ?? ''
    expect(unknownSummary).toContain('Reset time unknown. Orca will continue this chat at')
    expect(unknownSummary).toMatch(/2:30\s*PM/)

    // 2) Waiting + sameTime scheduled: usageLimitAutoContinue.scheduled IS translated in de ->
    //    German sentence MUST receive German-formatted 24h time (14:30), not English PM.
    const waitingFailure = {
      kind: 'usageLimitReached' as const,
      usageLimit: { window: 'session' as const, resetsAt: futureMs }
    }
    rerender(
      <TooltipProvider>
        <NativeChatOrcaStopContext.Provider value={activeStopView}>
          <NativeChatUsageLimitCard
            block={{ type: 'text', tone: 'warning', text: 'Codex hit its limit.' }}
            failure={waitingFailure}
            agentName="Codex"
            onSummary={(summary) => summaries.push(summary)}
          />
        </NativeChatOrcaStopContext.Provider>
      </TooltipProvider>
    )
    const deScheduledSummary = summaries.at(-1) ?? ''
    expect(deScheduledSummary).toContain('14:30')
    expect(deScheduledSummary).not.toMatch(/PM/)

    // 3) Ready + scheduled while non-actionable omits the cancel instruction in SR summary.
    await act(async () => {
      await i18n.changeLanguage('en')
    })
    const readyFailure = {
      kind: 'usageLimitReached' as const,
      usageLimit: { window: 'session' as const, resetsAt: FIXED_NOW - 60_000 }
    }
    rerender(
      <TooltipProvider>
        <NativeChatOrcaStopContext.Provider value={inactiveStopView}>
          <NativeChatUsageLimitCard
            block={{ type: 'text', tone: 'warning', text: 'Codex hit its limit.' }}
            failure={readyFailure}
            agentName="Codex"
            actionable={false}
            onSummary={(summary) => summaries.push(summary)}
          />
        </NativeChatOrcaStopContext.Provider>
      </TooltipProvider>
    )
    const readyNonActionable = summaries.at(-1) ?? ''
    expect(readyNonActionable).toContain('Codex has usage again.')
    expect(readyNonActionable).not.toContain('open More actions to cancel it')
  })

  it('keeps pure usage-limit notice rows visible inside subagent sheets', () => {
    const failure = {
      kind: 'usageLimitReached' as const,
      usageLimit: { window: 'session' as const, resetsAt: FIXED_NOW + 3600_000 }
    }
    const { container } = render(
      <NativeChatInSubagentSheet value>
        <NativeChatNoticeRow
          block={{
            type: 'text',
            tone: 'warning',
            text: 'Codex hit its session limit.',
            failure
          }}
          agentName="Codex"
          suppressUsageLimitRow
        />
      </NativeChatInSubagentSheet>
    )
    expect(container.textContent).toContain('Codex hit its session limit.')
  })
})
