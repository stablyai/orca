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

const state = vi.hoisted(() => ({ mounted: 0, mounts: 0 }))
vi.mock('./use-harness-switcher-entries', () => ({
  useHarnessSwitcherEntries: () => {
    useEffect(() => {
      state.mounted += 1
      state.mounts += 1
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
  state.mounts = 0
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  state.mounted = 0
  state.mounts = 0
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

it('runs only one warm read across many pickers in the same workspace', async () => {
  const workspaceSwitch: NativeChatHarnessSwitchControl = {
    ...harnessSwitch,
    worktreeId: 'wt-many'
  }
  render(
    <TooltipProvider>
      {Array.from({ length: 50 }, (_, index) => (
        <NativeChatPaneLifetime key={index} isVisible shown conversationKey={`many-${index}`}>
          <NativeChatSessionOptionPickers
            surface={surface}
            snapshot={LIVE}
            isWorking={false}
            harnessSwitch={workspaceSwitch}
          />
        </NativeChatPaneLifetime>
      ))}
    </TooltipProvider>
  )

  const buttons = screen.getAllByRole('button', { name: /^Opus, Claude/ })
  for (const button of buttons) {
    await act(async () => {
      fireEvent.focus(button)
    })
  }
  expect(state.mounted).toBe(1)
  expect(state.mounts).toBe(1)

  await act(async () => {
    vi.advanceTimersByTime(HARNESS_WARM_MS)
  })
  expect(state.mounted).toBe(0)
})

it('does not re-read on repeated hover/focus cycles in the same workspace', async () => {
  const cycleSwitch: NativeChatHarnessSwitchControl = {
    ...harnessSwitch,
    worktreeId: 'wt-cycle'
  }
  render(
    <TooltipProvider>
      <NativeChatPaneLifetime isVisible shown conversationKey="cycle">
        <NativeChatSessionOptionPickers
          surface={surface}
          snapshot={LIVE}
          isWorking={false}
          harnessSwitch={cycleSwitch}
        />
      </NativeChatPaneLifetime>
    </TooltipProvider>
  )

  const button = screen.getByRole('button', { name: /^Opus, Claude/ })
  for (let i = 0; i < 50; i += 1) {
    await act(async () => {
      fireEvent.focus(button)
    })
    await act(async () => {
      vi.advanceTimersByTime(HARNESS_WARM_MS + 1_000)
    })
  }
  expect(state.mounts).toBe(1)
  expect(state.mounted).toBe(0)
})

it('keeps at most one live warm read across workspaces', async () => {
  render(
    <TooltipProvider>
      <NativeChatPaneLifetime isVisible shown conversationKey="ws-a">
        <NativeChatSessionOptionPickers
          surface={surface}
          snapshot={LIVE}
          isWorking={false}
          harnessSwitch={{ ...harnessSwitch, worktreeId: 'wt-a' }}
        />
      </NativeChatPaneLifetime>
      <NativeChatPaneLifetime isVisible shown conversationKey="ws-b">
        <NativeChatSessionOptionPickers
          surface={surface}
          snapshot={LIVE}
          isWorking={false}
          harnessSwitch={{ ...harnessSwitch, worktreeId: 'wt-b' }}
        />
      </NativeChatPaneLifetime>
    </TooltipProvider>
  )

  const [buttonA, buttonB] = screen.getAllByRole('button', { name: /^Opus, Claude/ })
  await act(async () => {
    fireEvent.focus(buttonA!)
  })
  await act(async () => {
    fireEvent.focus(buttonB!)
  })
  expect(state.mounted).toBe(1)
})
