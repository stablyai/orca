// @vitest-environment happy-dom

import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'
import { AgentLaunchPickerDropdown } from './AgentLaunchPickerDropdown'
import { TooltipProvider } from '../ui/tooltip'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '../ui/dropdown-menu'

afterEach(cleanup)

const CLAUDE: AgentPickerEntry = {
  agent: 'claude',
  label: 'Claude',
  rows: [{ kind: 'chat', agent: 'claude' }],
  surfaces: ['chat'],
  defaultSurface: 'chat',
  terminal: {},
  structured: {},
  catalog: { origin: 'probe', fetchedAt: 1, models: [] },
  catalogRead: 'settled'
}

// A form holding no built-in agent: Blank Terminal, or a checked choice such as a custom agent.
function renderWithoutAgent(choiceChecked: boolean): void {
  render(
    <TooltipProvider>
      <DropdownMenu open modal={false}>
        <DropdownMenuTrigger>Open</DropdownMenuTrigger>
        <DropdownMenuContent>
          <AgentLaunchPickerDropdown
            entries={[CLAUDE]}
            agent={null}
            draftScope={{}}
            blankTerminal={{ id: 'blank', label: 'Blank Terminal', onSelect: vi.fn() }}
            choices={[
              {
                id: 'custom-acp-evot',
                label: 'evot (Chat)',
                leading: true,
                checked: choiceChecked,
                onSelect: vi.fn()
              }
            ]}
            onPaneChange={vi.fn()}
            onPick={vi.fn()}
            onClose={vi.fn()}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </TooltipProvider>
  )
}

it('opens on the Blank Terminal pane when the form holds Blank Terminal', () => {
  renderWithoutAgent(false)
  expect(document.querySelector('[data-agent-picker-blank-terminal]')).not.toBeNull()
})

it('opens on the agents, not Blank Terminal, when a checked choice holds the form', () => {
  renderWithoutAgent(true)
  expect(document.querySelector('[data-agent-picker-blank-terminal]')).toBeNull()
})
