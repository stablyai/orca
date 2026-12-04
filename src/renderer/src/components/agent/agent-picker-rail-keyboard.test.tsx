// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'
import { TooltipProvider } from '../ui/tooltip'
import { AgentPickerAgentRail, returnToAgentRail } from './AgentPickerAgentRail'

afterEach(cleanup)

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

it('keeps the rail in the Tab order with no pane and no Blank Terminal tab', () => {
  render(
    <TooltipProvider>
      <AgentPickerAgentRail
        entries={[entry('claude', 'Claude'), entry('codex', 'Codex')]}
        pane={null}
        onSelect={() => {}}
        paneRef={() => {}}
      />
    </TooltipProvider>
  )
  const tabs = screen.getAllByRole('tab')
  expect(tabs.map((tab) => tab.tabIndex)).toEqual([0, -1])
})

it('lets Shift+Tab move on when no rail tab can take focus', () => {
  render(
    <div onKeyDownCapture={returnToAgentRail}>
      <input cmdk-input="" aria-label="Search" />
    </div>
  )
  // Not cancelled: the browser's own backward focus move still runs.
  expect(fireEvent.keyDown(screen.getByLabelText('Search'), { key: 'Tab', shiftKey: true })).toBe(
    true
  )
})
