// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import type {
  SessionOptionDescriptor,
  SessionOptionsSurface
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { agentPickerAcquisitionDiagnostics } from '../../../../agent/agent-launch-picker-acquisition'
import { NativeChatSessionOptionPickers } from './NativeChatSessionOptionPickers'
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
    { kind: 'chat' as const, agent: 'codex' as const },
    { kind: 'chat' as const, agent: 'claude' as const }
  ],
  detection: {
    detectedIds: ['codex', 'claude'],
    isLoading: false,
    isRefetching: false,
    error: null
  }
}

vi.mock('../../../../agent/launch-menu/use-new-tab-agent-menu-rows', () => ({
  useAgentMenuObservation: () => ({ model: settledMenuModel })
}))

const catalogCalls = vi.hoisted((): string[] => [])

vi.mock('../../../../agent/agent-launch-picker-host-reads', () => ({
  agentPickerModelCatalogReads: () => ({
    catalog: async (entry: AgentPickerEntry) => {
      catalogCalls.push(entry.agent)
      return { origin: 'probe' as const, fetchedAt: 1, models: [] }
    },
    refreshOnInvalidation: () => false
  }),
  readAgentPickerLaunchSupport: async () => ({})
}))

vi.mock('../../../../runtime/agent-launch-settings/agent-launch-settings-transport', () => ({
  readHostAgentLaunchDefaults: async () => null
}))

const liveObservers = () =>
  agentPickerAcquisitionDiagnostics().reduce((sum, item) => sum + item.observers, 0)

beforeEach(() => {
  vi.useFakeTimers()
  catalogCalls.length = 0
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  catalogCalls.length = 0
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

const baseHarnessSwitch: NativeChatHarnessSwitchControl = {
  activeAgent: 'claude',
  selectedAgent: 'claude',
  pendingSwitch: null,
  switching: false,
  switchTo: async () => true
}

function renderPicker(harnessSwitch: NativeChatHarnessSwitchControl, conversationKey: string) {
  render(
    <TooltipProvider>
      <NativeChatPaneLifetime isVisible shown conversationKey={conversationKey}>
        <NativeChatSessionOptionPickers
          surface={surface}
          snapshot={LIVE}
          isWorking={false}
          harnessSwitch={harnessSwitch}
        />
      </NativeChatPaneLifetime>
    </TooltipProvider>
  )
  return screen.getByRole('button', { name: /^Opus, Claude/ })
}

// Perf contract: hovering or focusing the closed model pill must not read agent catalogs,
// allocate acquisition observers, or arm timers; opening reads active agent first and closing cleans up.
it('starts zero catalog reads on hover/focus, reads active agent first on open, and cleans up on close', async () => {
  const pill = renderPicker({ ...baseHarnessSwitch, worktreeId: 'wt-hover' }, 'chat-hover')

  await act(async () => {
    fireEvent.pointerEnter(pill)
    fireEvent.focus(pill)
    fireEvent.blur(pill)
    vi.advanceTimersByTime(10_000)
  })

  expect(catalogCalls).toEqual([])
  expect(agentPickerAcquisitionDiagnostics()).toEqual([])
  expect(vi.getTimerCount()).toBe(0)

  await act(async () => {
    fireEvent.keyDown(pill, { key: 'ArrowDown' })
  })

  expect(catalogCalls.length).toBeGreaterThan(0)
  expect(catalogCalls[0]).toBe('claude')
  expect(liveObservers()).toBeGreaterThan(0)

  await act(async () => {
    fireEvent.keyDown(document.activeElement ?? pill, { key: 'Escape' })
  })

  expect(liveObservers()).toBe(0)
  expect(agentPickerAcquisitionDiagnostics()).toEqual([])
})

it('reads zero catalogs for dimmed stub agents when harness switching is unavailable', async () => {
  const pill = renderPicker(
    {
      ...baseHarnessSwitch,
      worktreeId: 'wt-unavailable',
      unavailable: { environmentId: 'env-old', reason: 'host-unsupported' }
    },
    'chat-unavailable'
  )

  await act(async () => {
    fireEvent.keyDown(pill, { key: 'ArrowDown' })
  })

  expect(catalogCalls.filter((agent) => agent !== 'claude')).toEqual([])

  await act(async () => {
    fireEvent.keyDown(document.activeElement ?? pill, { key: 'Escape' })
  })

  expect(liveObservers()).toBe(0)
  expect(agentPickerAcquisitionDiagnostics()).toEqual([])
})
