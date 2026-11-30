import type { ReactNode } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { RealComposer } from '../tools/tasks/dock/worker-dock-stack-fixture'
import { NativeChatUsageLimitDock } from './NativeChatUsageLimitDock'
import {
  UsageLimitFixtureProviders,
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
