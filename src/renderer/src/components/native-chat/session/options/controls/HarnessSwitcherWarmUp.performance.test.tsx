// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type {
  SessionOptionDescriptor,
  SessionOptionsSurface
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import {
  agentPickerAcquisitionDiagnostics,
  type observeAgentPickerAcquisition
} from '../../../../agent/agent-launch-picker-acquisition'
import type * as AgentLaunchPickerAcquisition from '../../../../agent/agent-launch-picker-acquisition'
import { NativeChatSessionOptionPickers } from './NativeChatSessionOptionPickers'
import { HARNESS_WARM_MS } from './HarnessSwitcherWarmUp'
import { NativeChatPaneLifetime } from '../../../pane/ownership/native-chat-pane-lifetime'
import { TooltipProvider } from '../../../../ui/tooltip'
import type { NativeChatHarnessSwitchControl } from '../structured/use-native-chat-harness-switch'

vi.mock(
  '../../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => true })
)

const settledMenuModel = {
  state: 'settled' as const,
  rows: [
    {
      agent: 'claude' as const,
      label: 'Claude',
      cli: { detected: true, binaryPath: '/usr/local/bin/claude' },
      chat: { supported: true, available: true }
    }
  ],
  detection: {
    detectedIds: ['claude'],
    isLoading: false,
    isRefetching: false,
    error: null
  }
}

vi.mock('../../../../agent/launch-menu/use-new-tab-agent-menu-rows', () => ({
  useAgentMenuObservation: () => ({ model: settledMenuModel })
}))

vi.mock('../../../../agent/agent-launch-picker-host-reads', () => ({
  agentPickerModelCatalogReads: () => ({
    catalog: async () => ({ origin: 'probe' as const, fetchedAt: 1, models: [] }),
    refreshOnInvalidation: () => false
  }),
  readAgentPickerLaunchSupport: async () => ({})
}))

vi.mock('../../../../runtime/agent-launch-settings/agent-launch-settings-transport', () => ({
  readHostAgentLaunchDefaults: async () => null
}))

const state = vi.hoisted(() => ({ acquisitions: 0, maxObservers: 0 }))
vi.mock('../../../../agent/agent-launch-picker-acquisition', async (importOriginal) => {
  const actual = await importOriginal<typeof AgentLaunchPickerAcquisition>()
  return {
    ...actual,
    observeAgentPickerAcquisition: (...args: Parameters<typeof observeAgentPickerAcquisition>) => {
      state.acquisitions += 1
      const stop = actual.observeAgentPickerAcquisition(...args)
      const live = actual
        .agentPickerAcquisitionDiagnostics()
        .reduce((sum, item) => sum + item.observers, 0)
      if (live > state.maxObservers) {
        state.maxObservers = live
      }
      return stop
    }
  }
})

const liveObservers = () =>
  agentPickerAcquisitionDiagnostics().reduce((sum, item) => sum + item.observers, 0)

beforeEach(() => {
  vi.useFakeTimers()
  state.acquisitions = 0
  state.maxObservers = 0
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  state.acquisitions = 0
  state.maxObservers = 0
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

// Perf contract (PR #56200): closed harness switchers must not retain live inventory observers
// at rest across composers or after an interaction window ends.
it('holds zero warm observers at rest and releases them after the intent window', async () => {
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

  expect(liveObservers()).toBe(0)
  expect(state.acquisitions).toBe(0)

  const buttons = screen.getAllByRole('button', { name: /^Opus, Claude/ })
  const first = buttons[0]!

  await act(async () => {
    fireEvent.focus(first)
  })
  expect(liveObservers()).toBe(1)
  expect(state.maxObservers).toBe(1)

  await act(async () => {
    vi.advanceTimersByTime(HARNESS_WARM_MS)
  })
  expect(liveObservers()).toBe(0)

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
  expect(liveObservers()).toBe(0)
})

it('runs only one warm acquisition across many pickers in the same workspace', async () => {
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
  expect(liveObservers()).toBe(1)
  expect(state.maxObservers).toBe(1)
  expect(state.acquisitions).toBe(1)

  await act(async () => {
    vi.advanceTimersByTime(HARNESS_WARM_MS)
  })
  expect(liveObservers()).toBe(0)
})

it('does not re-acquire on repeated hover/focus cycles in the same workspace', async () => {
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
  expect(state.acquisitions).toBe(1)
  expect(liveObservers()).toBe(0)
})

it('keeps peak live observers at one and bounds alternating A/B workspace hovers', async () => {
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
  for (let i = 0; i < 50; i += 1) {
    await act(async () => {
      fireEvent.focus(i % 2 === 0 ? buttonA! : buttonB!)
    })
  }
  expect(state.acquisitions).toBe(2)
  expect(state.maxObservers).toBe(1)
  expect(liveObservers()).toBe(1)

  await act(async () => {
    vi.advanceTimersByTime(HARNESS_WARM_MS)
  })
  expect(liveObservers()).toBe(0)
})
