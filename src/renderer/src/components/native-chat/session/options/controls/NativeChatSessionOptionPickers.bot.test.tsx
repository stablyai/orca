// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import type {
  SessionOptionDescriptor,
  SessionOptionsSurface
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { NativeChatSessionOptionPickers } from './NativeChatSessionOptionPickers'
import { TooltipProvider } from '../../../../ui/tooltip'
import type { NativeChatHarnessSwitchControl } from '../structured/use-native-chat-harness-switch'

vi.mock(
  '../../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => false })
)
vi.mock('@/lib/agent-session/launch/inventory/useAgentDetectionTarget', () => ({
  useAgentDetectionTargetForWorktree: () => undefined
}))
vi.mock('../../../../agent/launch-menu/use-new-tab-agent-menu-rows', () => ({
  useAgentMenuObservation: () => ({ model: { state: 'settled' as const, rows: [] } })
}))
vi.mock('../../../../agent/use-agent-launch-picker-inventory', () => ({
  useAgentLaunchPickerInventory: () => []
}))

afterEach(() => cleanup())

const entry = (agent: 'claude' | 'codex', label: string): AgentPickerEntry => ({
  agent,
  label,
  rows: [],
  surfaces: ['chat'],
  defaultSurface: 'chat',
  terminal: {},
  structured: {},
  catalog: { origin: 'probe', fetchedAt: 1, models: [] },
  catalogRead: 'settled'
})

const MODEL: SessionOptionDescriptor = {
  id: 'model',
  category: 'model',
  label: 'Model',
  transport: 'agent-session',
  settable: true,
  valueSource: 'reported',
  kind: {
    type: 'select',
    currentValue: 'Sonnet 5.5',
    choices: [{ value: 'Sonnet 5.5', label: 'Sonnet 5.5' }]
  }
}

function renderPill(allowProviderSwitch: boolean): void {
  const surface: SessionOptionsSurface = {
    getSnapshot: () => [MODEL],
    subscribe: () => () => {},
    setOption: async () => ({ ok: true, snapshot: [MODEL] }),
    invokeAction: async () => ({ ok: true, snapshot: [MODEL] })
  }
  const harnessSwitch: NativeChatHarnessSwitchControl = {
    activeAgent: 'claude',
    selectedAgent: 'claude',
    pendingSwitch: null,
    pickedTargetSelection: undefined,
    switching: false,
    entries: [entry('claude', 'Claude'), entry('codex', 'Codex')],
    ...(allowProviderSwitch ? { allowProviderSwitch: true } : {}),
    switchTo: async () => true
  }
  render(
    <TooltipProvider>
      <NativeChatSessionOptionPickers
        surface={surface}
        snapshot={[MODEL]}
        isWorking={false}
        harnessSwitch={harnessSwitch}
      />
    </TooltipProvider>
  )
}

it('shows the agent switcher on a bot chat while switching is unreleased', () => {
  renderPill(true)
  const trigger = screen.getByRole('button', { name: 'Sonnet 5.5, Claude' })
  expect(trigger.querySelector('[data-agent-icon="claude"]')).not.toBeNull()
})

it('keeps an ordinary chat on the plain model picker while switching is unreleased', () => {
  renderPill(false)
  const trigger = screen.getByRole('button', { name: /Model/ })
  expect(trigger.querySelector('[data-agent-icon]')).toBeNull()
})
