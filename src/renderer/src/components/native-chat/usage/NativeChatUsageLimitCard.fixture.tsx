import { useRef, useState, type ReactNode } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { RealComposer } from '../tools/tasks/dock/worker-dock-stack-fixture'
import { NativeChatAntigravityAuthContext } from '../antigravity-auth/native-chat-antigravity-auth'
import { MessageRow } from '../messages/rows/NativeChatMessageRow'
import { NativeChatUsageLimitDock } from './NativeChatUsageLimitDock'
import { useUsageLimitDockFocusRecovery } from './native-chat-usage-limit-dock-focus'
import {
  UsageLimitFixtureProviders,
  usageLimitFixtureBlock,
  usageLimitFixtureMessages,
  type UsageLimitFixtureState as State
} from './native-chat-usage-limit-fixture-state'

// Dev-only: the dock's usage-limit card on the message box, in each state. 260px is under the
// card's 300px stacking width.
const PANE_WIDTHS = [260, 390, 720] as const

function UsageLimitPanes({
  state,
  active,
  widths
}: {
  state: State
  active: boolean
  widths: readonly number[]
}): ReactNode {
  return (
    <UsageLimitFixtureProviders state={state} active={active}>
      {(block) => (
        <div className="native-chat-appearance flex flex-col gap-4 bg-chat-pane p-3">
          {widths.map((width) => (
            <div key={width} style={{ width }} className="border border-dashed border-border">
              <div className="px-3 pt-1 text-2xs text-muted-foreground">{width}px pane</div>
              <NativeChatUsageLimitDock
                messages={usageLimitFixtureMessages(block)}
                agentName={state.agent}
                joinTo="composer"
              >
                <RealComposer />
              </NativeChatUsageLimitDock>
            </div>
          ))}
        </div>
      )}
    </UsageLimitFixtureProviders>
  )
}

const fixture = (
  state: State,
  {
    active = true,
    widths = PANE_WIDTHS,
    interact
  }: {
    active?: boolean
    widths?: readonly number[]
    interact?: (frame: HTMLElement) => void | Promise<void>
  } = {}
) =>
  defineFixture({
    width: Math.max(...widths) + 40,
    render: () => <UsageLimitPanes state={state} active={active} widths={widths} />,
    interact
  })

export const codexSession = fixture({
  agent: 'Codex',
  window: 'session',
  resetIn: 134,
  frame: true
})
export const claudeSwitch = fixture({
  agent: 'Claude',
  window: 'session',
  resetIn: 134,
  account: 'switch'
})
export const claudeAllAccountsSpent = fixture({
  agent: 'Claude',
  window: 'session',
  resetIn: 134,
  account: 'switch',
  accountRecovery: (now) => ({
    kind: 'all-spent',
    firstBack: now + 90 * 60_000,
    nextSpent: { id: 'work', label: 'Work demo', resetsAt: now + 90 * 60_000 }
  })
})
export const claudeNoOtherAccount = fixture({
  agent: 'Claude',
  window: 'session',
  resetIn: 134,
  accountRecovery: () => ({ kind: 'none', currentLabel: 'Personal demo' })
})
export const claudeAccountHistoryBlocked = fixture({
  agent: 'Claude',
  window: 'session',
  resetIn: 134,
  accountRecovery: () => ({ kind: 'blocked' })
})
export const claudeAccountLoading = fixture({
  agent: 'Claude',
  window: 'session',
  resetIn: 134,
  account: 'loading'
})
export const weekly = fixture({ agent: 'Codex', window: 'weekly', resetIn: 2 * 24 * 60 + 90 })
export const noResetTime = fixture({ agent: 'Codex' })
export const autoOff = fixture({ agent: 'Codex', window: 'session', resetIn: 134, auto: 'off' })
export const autoScheduled = fixture({
  agent: 'Claude',
  window: 'session',
  resetIn: 134,
  auto: 'scheduled',
  account: 'switch'
})
export const autoScheduledLater = fixture({
  agent: 'Codex',
  window: 'session',
  resetIn: 134,
  autoIn: 254,
  auto: 'scheduled'
})
export const autoCancelled = fixture({
  agent: 'Codex',
  window: 'session',
  resetIn: 134,
  auto: 'cancelled'
})
export const autoFailed = fixture({
  agent: 'Codex',
  window: 'session',
  resetIn: 134,
  auto: 'failed'
})
export const resetPassed = fixture({ agent: 'Codex', window: 'session', resetIn: -1, frame: true })
export const readyAutoPending = fixture({
  agent: 'Codex',
  window: 'session',
  resetIn: -1,
  autoIn: 120,
  auto: 'scheduled'
})
export const handOffPreparing = fixture({
  agent: 'Codex',
  window: 'session',
  resetIn: 134,
  handOff: 'preparing'
})
export const extraUsageAllTools = fixture({
  agent: 'Claude',
  window: 'credits',
  resetIn: 134,
  auto: 'off',
  account: 'switch',
  frame: true
})
// The chat continued: the card is gone and nothing else changes.
export const resumed = fixture(
  { agent: 'Codex', window: 'session', resetIn: 134 },
  { active: false }
)

// The narrowest and widest panes the row must hold, with every tool showing.
export const allToolsExtremes = fixture(
  { agent: 'Claude', window: 'weeklyModel', resetIn: 134, auto: 'scheduled', account: 'switch' },
  { widths: [220, 800] }
)

// Opens More, then "Show details", in each pane. Synthetic clicks read as keyboard input, so the
// restored focus is dropped to keep the shot free of a keyboard focus ring.
export const detailsExpanded = fixture(
  { agent: 'Codex', window: 'session', resetIn: 134, frame: true },
  {
    interact: async (frame) => {
      for (const trigger of frame.querySelectorAll<HTMLButtonElement>(
        'button[aria-label="More actions"]'
      )) {
        trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
        await new Promise((resolve) => setTimeout(resolve, 50))
        Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
          .find((item) => item.textContent === 'Show details')
          ?.click()
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      const focused = document.activeElement
      if (focused instanceof HTMLElement) {
        focused.blur()
      }
    }
  }
)

// Presses the clock to cancel the schedule, then opens More: resume replaces Settings on the clock,
// so Settings must still be in the menu.
export const clockCancelledMoreOpen = fixture(
  { agent: 'Codex', window: 'session', resetIn: 134, auto: 'scheduled' },
  {
    widths: [390],
    interact: async (frame) => {
      const clock = frame.querySelector<HTMLButtonElement>('button[aria-label^="Don\'t continue"]')
      clock?.click()
      await new Promise((resolve) => setTimeout(resolve, 50))
      for (const trigger of frame.querySelectorAll<HTMLButtonElement>(
        'button[aria-label="More actions"]'
      )) {
        trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      const focused = document.activeElement
      if (focused instanceof HTMLElement) {
        focused.blur()
      }
    }
  }
)

// A switch moved the chat to an account that is itself out of quota: it waits for that account.
export const antigravityAccountOutOfQuota = fixture({
  agent: 'Antigravity',
  window: 'session',
  resetIn: 40,
  account: 'switch',
  limitedAccount: { email: 'personal@example.com', resetIn: 190 }
})

// The same, when the saved account it moved to has no email.
export const antigravityUnnamedAccountOutOfQuota = fixture({
  agent: 'Antigravity',
  window: 'session',
  resetIn: 40,
  account: 'switch',
  limitedAccount: { email: '', resetIn: 190 }
})

function FocusRecoveryPane({
  paneId,
  scopeKey
}: {
  paneId: 'a' | 'b'
  scopeKey: string
}): ReactNode {
  const rootRef = useRef<HTMLDivElement>(null)
  const questionRef = useRef<HTMLTextAreaElement>(null)
  const [ticks, setTicks] = useState(0)
  const [mounted, setMounted] = useState(true)
  const focusController = useUsageLimitDockFocusRecovery({
    rootRef,
    isVisible: true,
    scopeKey,
    composerShown: true,
    answerablePrompt: false,
    questionAnswerInputRef: questionRef,
    focusComposer: () => {
      rootRef.current
        ?.querySelector<HTMLElement>('[data-native-chat-prompt-editor="true"]')
        ?.focus()
    }
  })
  return (
    <div
      ref={rootRef}
      data-test-pane={paneId}
      data-render-ticks={ticks}
      className="native-chat-appearance flex w-[390px] flex-col gap-2 border border-dashed border-border bg-chat-pane p-3"
    >
      <div className="flex items-center gap-2 text-xs">
        <button type="button" data-rerender={paneId} onClick={() => setTicks((n) => n + 1)}>
          Rerender {paneId} ({ticks})
        </button>
        <button type="button" data-unmount={paneId} onClick={() => setMounted(false)}>
          Unmount {paneId}
        </button>
      </div>
      <UsageLimitFixtureProviders
        state={{ agent: 'Codex', window: 'session', resetIn: 134, auto: 'off', frame: true }}
        active
      >
        {(block) =>
          mounted ? (
            <NativeChatUsageLimitDock
              messages={usageLimitFixtureMessages(block)}
              agentName="Codex"
              joinTo="composer"
              scopeKey={scopeKey}
              focusController={focusController}
            >
              <RealComposer />
            </NativeChatUsageLimitDock>
          ) : (
            <RealComposer />
          )
        }
      </UsageLimitFixtureProviders>
    </div>
  )
}

/** Two visible panes sharing one document: verifies parent rerenders keep card focus and unmounting
 *  one pane's dock never steals focus from the other pane's focused card or portalled menu. */
export const focusRecoveryTwoPanes = defineFixture({
  width: 840,
  render: () => (
    <div className="flex gap-4 bg-background p-3">
      <FocusRecoveryPane paneId="a" scopeKey="host:sess-a:1" />
      <FocusRecoveryPane paneId="b" scopeKey="host:sess-b:1" />
    </div>
  )
})

const ANTIGRAVITY_FIXTURE_AUTH = {
  host: { kind: 'local' as const },
  ownLogin: false,
  keyAndAdc: true,
  switching: null,
  switchTo: () => {},
  signInWithGoogle: () => {},
  openSettings: () => {},
  refresh: () => {},
  detection: {
    method: 'oauth-personal' as const,
    googleSignIn: { personal: true, business: false },
    apiKey: { available: true, source: 'saved' as const },
    adc: { available: false, project: null },
    liveChats: 0
  }
}

/** Mixed-block system message vs pure historical usage-limit row vs Antigravity auth recovery. */
export const mixedAndHistoricalRows = defineFixture({
  width: 480,
  render: () => {
    const now = Date.now()
    const codexBlock = usageLimitFixtureBlock(
      { agent: 'Codex', window: 'session', resetIn: 134, frame: true },
      now
    )
    const antigravityBlock = usageLimitFixtureBlock(
      { agent: 'Antigravity', window: 'session', resetIn: 134 },
      now
    )
    return (
      <div className="native-chat-appearance flex flex-col gap-3 bg-chat-pane p-4">
        <div data-row="pure-historical">
          <MessageRow
            message={{
              id: 'pure-1',
              role: 'system',
              blocks: [codexBlock],
              timestamp: null,
              source: 'transcript'
            }}
            agentName="Codex"
            expandSignal={false}
            onScrollMessageToTop={() => {}}
          />
        </div>
        <div data-row="mixed-usage-limit">
          <MessageRow
            message={{
              id: 'mixed-1',
              role: 'system',
              blocks: [codexBlock, { type: 'text', text: 'Extra system note.' }],
              timestamp: null,
              source: 'transcript'
            }}
            agentName="Codex"
            expandSignal={false}
            onScrollMessageToTop={() => {}}
          />
        </div>
        <div data-row="antigravity-historical">
          <NativeChatAntigravityAuthContext.Provider value={ANTIGRAVITY_FIXTURE_AUTH}>
            <MessageRow
              message={{
                id: 'ag-1',
                role: 'system',
                blocks: [antigravityBlock],
                timestamp: null,
                source: 'transcript'
              }}
              agentName="Antigravity"
              expandSignal={false}
              onScrollMessageToTop={() => {}}
            />
          </NativeChatAntigravityAuthContext.Provider>
        </div>
      </div>
    )
  }
})
