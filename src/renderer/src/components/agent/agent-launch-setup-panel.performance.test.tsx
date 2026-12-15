// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AgentLaunchSetupPanel } from './AgentLaunchSetupPanel'
import { agentPickerModels } from '../../../../shared/agent-launch/picker/agent-launch-picker-catalog'
import type * as catalog from '../../../../shared/agent-launch/picker/agent-launch-picker-catalog'
import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '../../../../shared/agent-launch/picker/agent-launch-picker'

vi.mock('../../../../shared/agent-launch/picker/agent-launch-picker-catalog', async (actual) => {
  const real = await actual<typeof catalog>()
  return { ...real, agentPickerModels: vi.fn(real.agentPickerModels) }
})

afterEach(cleanup)

// A wide catalog: projecting it is the per-render cost typing must not repeat.
const ENTRY: AgentPickerEntry = {
  agent: 'opencode',
  label: 'OpenCode',
  rows: [{ kind: 'cli', agent: 'opencode', chat: true }],
  surfaces: ['chat', 'terminal'],
  defaultSurface: 'chat',
  terminal: {},
  structured: {},
  catalog: {
    origin: 'probe',
    fetchedAt: 1,
    models: Array.from({ length: 2000 }, (_, i) => ({
      id: `p/model-${i}`,
      label: `Model ${i}`,
      isDefault: false,
      efforts: []
    }))
  },
  catalogRead: 'settled'
}
const DRAFT: AgentPickerDraft = { agent: 'opencode', surface: 'chat', choices: {} }

it('projects the catalog once while the user types a search, not once per keystroke', () => {
  render(
    <TooltipProvider>
      <AgentLaunchSetupPanel
        entry={ENTRY}
        draft={DRAFT}
        getDraft={() => DRAFT}
        onDraftChange={() => {}}
        onUse={() => true}
      />
    </TooltipProvider>
  )
  const projected = vi.mocked(agentPickerModels).mock.calls.length
  const input = screen.getByRole('combobox')
  for (const query of ['m', 'mo', 'mod', 'mode', 'model']) {
    fireEvent.change(input, { target: { value: query } })
  }
  expect(vi.mocked(agentPickerModels).mock.calls.length).toBe(projected)
})
