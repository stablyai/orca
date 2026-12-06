// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import type {
  SessionOptionDescriptor,
  SessionOptionsSurface
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { NativeChatSessionOptionPickers } from './NativeChatSessionOptionPickers'

afterEach(cleanup)

const snapshot: SessionOptionDescriptor[] = [
  {
    id: 'model',
    category: 'model',
    label: 'Model',
    transport: 'agent-session',
    settable: true,
    valueSource: 'reported',
    kind: {
      type: 'select',
      currentValue: 'claude-sonnet-4-6',
      choices: [{ value: 'claude-sonnet-4-6', label: 'Sonnet 4.6' }]
    }
  }
]

const surface: SessionOptionsSurface = {
  getSnapshot: () => snapshot,
  subscribe: () => () => {},
  setOption: async () => ({ ok: true, snapshot }),
  invokeAction: async () => ({ ok: true, snapshot })
}

function entry(agent: AgentPickerEntry['agent'], label: string, model: string): AgentPickerEntry {
  return {
    agent,
    label,
    rows: [],
    surfaces: ['chat'],
    defaultSurface: 'chat',
    terminal: {},
    structured: { model },
    catalog: {
      origin: 'probe',
      fetchedAt: 1,
      models: [{ id: model, label: model, isDefault: true, efforts: [] }]
    },
    catalogRead: 'settled'
  }
}

it('renders agent switching in the composer when the release gate is on', async () => {
  render(
    <TooltipProvider>
      <NativeChatSessionOptionPickers
        surface={surface}
        snapshot={snapshot}
        isWorking={false}
        defaultOpen
        harnessSwitch={{
          activeAgent: 'claude',
          pendingSwitch: null,
          selectedAgent: 'claude',
          switching: false,
          entries: [
            entry('claude', 'Claude', 'claude-sonnet-4-6'),
            entry('codex', 'Codex', 'gpt-6.2-sol')
          ],
          switchTo: async () => true
        }}
      />
    </TooltipProvider>
  )

  expect(await screen.findByRole('tab', { name: 'Codex' })).not.toBeNull()
})
