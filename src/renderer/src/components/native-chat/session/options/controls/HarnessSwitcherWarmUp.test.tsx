// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import type {
  SessionOptionDescriptor,
  SessionOptionsSurface
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { NativeChatSessionOptionPickers } from './NativeChatSessionOptionPickers'
import { requestHarnessWarmUp, resetHarnessWarmUpForTests } from './HarnessSwitcherWarmUp'
import { NativeChatPaneLifetime } from '../../../pane/ownership/native-chat-pane-lifetime'
import { TooltipProvider } from '../../../../ui/tooltip'
import type { NativeChatHarnessSwitchControl } from '../structured/use-native-chat-harness-switch'

vi.mock(
  '../../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => true })
)

function entry(agent: 'claude' | 'codex', label: string): AgentPickerEntry {
  return {
    agent,
    label,
    rows: [],
    surfaces: ['chat'],
    defaultSurface: 'chat',
    terminal: {},
    structured: {},
    catalog: { origin: 'probe', fetchedAt: 1, models: [] },
    catalogRead: 'settled'
  }
}

// A cold inventory: the first read returns nothing yet; reads after it have the agents.
const inventory = vi.hoisted(() => ({ reads: 0 }))
vi.mock('./use-harness-switcher-entries', () => ({
  useHarnessSwitcherEntries: () =>
    inventory.reads++ === 0 ? [] : [entry('claude', 'Claude'), entry('codex', 'Codex')]
}))

afterEach(() => {
  cleanup()
  inventory.reads = 0
  resetHarnessWarmUpForTests()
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

function renderComposer(shown = true) {
  render(
    <NativeChatPaneLifetime isVisible shown={shown} conversationKey="chat">
      <TooltipProvider>
        <NativeChatSessionOptionPickers
          surface={surface}
          snapshot={LIVE}
          isWorking={false}
          harnessSwitch={harnessSwitch}
        />
      </TooltipProvider>
    </NativeChatPaneLifetime>
  )
  return screen.getByRole('button', { name: /Model/ })
}

it('reads no agents for a closed composer until its picker button is hovered or focused', () => {
  renderComposer()
  expect(inventory.reads).toBe(0)
})

it('opens on every agent, with no stand-in first frame, after a keyboard focus warmed it', async () => {
  const button = renderComposer()
  await act(async () => fireEvent.focus(button))
  expect(inventory.reads).toBeGreaterThan(0)
  await act(async () => fireEvent.keyDown(button, { key: 'ArrowDown' }))
  expect(screen.getByRole('tab', { name: 'Codex' })).toBeTruthy()
})

it('reads nothing from a pane kept connected but hidden while a workspace hands off to it', async () => {
  renderComposer(false)
  await act(async () => requestHarnessWarmUp())
  expect(inventory.reads).toBe(0)
})
