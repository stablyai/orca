// @vitest-environment happy-dom

import { useEffect } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type {
  SessionOptionDescriptor,
  SessionOptionsSurface
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { NativeChatSessionOptionPickers } from './NativeChatSessionOptionPickers'
import { HARNESS_WARM_MS } from './HarnessSwitcherWarmUp'
import { NativeChatPaneLifetime } from '../../../pane/ownership/native-chat-pane-lifetime'
import { TooltipProvider } from '../../../../ui/tooltip'
import type { NativeChatHarnessSwitchControl } from '../structured/use-native-chat-harness-switch'

vi.mock(
  '../../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => true })
)

const state = vi.hoisted(() => ({ mounted: 0 }))
vi.mock('./use-harness-switcher-entries', () => ({
  useHarnessSwitcherEntries: () => {
    useEffect(() => {
      state.mounted += 1
      return () => {
        state.mounted -= 1
      }
    }, [])
    return []
  }
}))

beforeEach(() => {
  vi.useFakeTimers()
  state.mounted = 0
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  state.mounted = 0
})

const LIVE: SessionOptionDescriptor[] = [
  {
    id: 'model',
    category: 'model',
    label: 'Model',
    transport: 'agent-session',
    settable: true,
    valueSource: 'reported',
    kind: { type: 'select', currentValue: 'Opus', choices: [{ value: 'Opus', label: 'Opus' }] }
  }
]
const surface: SessionOptionsSurface = {
  getSnapshot: () => LIVE,
  subscribe: () => () => {},
  setOption: async () => ({ ok: true, snapshot: LIVE }),
  invokeAction: async () => ({ ok: true, snapshot: LIVE })
}
const harnessSwitch: NativeChatHarnessSwitchControl = {
  activeAgent: 'claude',
  selectedAgent: 'claude',
  pendingSwitch: null,
  switching: false,
  switchTo: async () => true
}

// Perf contract (PR #56200): closed harness switchers must not retain live inventory subscriptions
// at rest across composers or after an interaction window ends.
it('holds zero warm subscriptions at rest and releases them after the intent window', async () => {
  render(
    <TooltipProvider>
      {Array.from({ length: 50 }, (_, index) => (
        <NativeChatPaneLifetime key={index} isVisible shown conversationKey={`chat-${index}`}>
          <NativeChatSessionOptionPickers
            surface={surface}
            snapshot={LIVE}
            isWorking={false}
            harnessSwitch={harnessSwitch}
          />
        </NativeChatPaneLifetime>
      ))}
    </TooltipProvider>
  )

  expect(state.mounted).toBe(0)

  const buttons = screen.getAllByRole('button', { name: /^Opus, Claude/ })
  const first = buttons[0]!

  await act(async () => {
    fireEvent.focus(first)
  })
  expect(state.mounted).toBe(1)

  await act(async () => {
    vi.advanceTimersByTime(HARNESS_WARM_MS)
  })
  expect(state.mounted).toBe(0)

  await act(async () => {
    fireEvent.focus(first)
  })
  await act(async () => {
    fireEvent.keyDown(first, { key: 'ArrowDown' })
  })
  await act(async () => {
    fireEvent.keyDown(document.activeElement ?? first, { key: 'Escape' })
  })
  await act(async () => {
    vi.advanceTimersByTime(HARNESS_WARM_MS)
  })
  expect(state.mounted).toBe(0)
})
