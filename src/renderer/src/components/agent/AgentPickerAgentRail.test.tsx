// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import {
  AgentPickerAgentRail,
  useAgentPickerRailPane,
  type AgentPickerAgentRailProps
} from './AgentPickerAgentRail'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'

afterEach(cleanup)

const entry = (agent: 'claude' | 'codex' | 'grok', label: string): AgentPickerEntry => ({
  agent,
  label,
  rows: [{ kind: 'cli', agent, chat: true }],
  surfaces: ['chat', 'terminal'],
  defaultSurface: 'chat',
  terminal: {},
  structured: {},
  catalog: { origin: 'probe', fetchedAt: 1, models: [] },
  catalogRead: 'settled'
})
const ENTRIES = [entry('claude', 'Claude'), entry('codex', 'Codex'), entry('grok', 'Grok')]

function RailWithSearch(props: AgentPickerAgentRailProps & { searchDisabled?: boolean }) {
  const { searchDisabled, ...rail } = props
  const railPane = useAgentPickerRailPane()
  return (
    <TooltipProvider delayDuration={0}>
      <div data-agent-launch-picker="">
        <AgentPickerAgentRail {...rail} paneRef={railPane.paneRef} />
        {railPane.frame(
          <input cmdk-input="" aria-label="Search models" disabled={searchDisabled} />
        )}
        <button type="button">Switch</button>
      </div>
    </TooltipProvider>
  )
}

function renderRail(props: Partial<AgentPickerAgentRailProps> & { searchDisabled?: boolean } = {}) {
  const onSelect = vi.fn()
  const onLeaveUp = vi.fn()
  render(
    <RailWithSearch
      entries={ENTRIES}
      pane="codex"
      onSelect={onSelect}
      onLeaveUp={onLeaveUp}
      {...props}
    />
  )
  return { onSelect, onLeaveUp }
}

const tab = (name: string) => screen.getByRole('tab', { name })
const press = (key: string, shiftKey = false) =>
  fireEvent.keyDown(document.activeElement ?? document.body, { key, shiftKey })

it('marks only the browsed agent selected and keeps it the one tab stop', () => {
  renderRail({ blankTerminal: { id: 'blank', label: 'Blank Terminal', onSelect: () => {} } })
  expect(screen.getByRole('tablist').getAttribute('aria-orientation')).toBe('vertical')
  expect(
    screen.getAllByRole('tab').map((node) => [node.getAttribute('aria-label'), node.tabIndex])
  ).toEqual([
    ['Blank Terminal', -1],
    ['Claude', -1],
    ['Codex', 0],
    ['Grok', -1]
  ])
  expect(tab('Codex').getAttribute('aria-selected')).toBe('true')
})

it('moves focus down and up the rail, wraps at the end, and jumps with Home and End', () => {
  const { onSelect } = renderRail({ onLeaveUp: undefined })
  tab('Codex').focus()
  press('ArrowDown')
  expect(document.activeElement).toBe(tab('Grok'))
  press('ArrowDown')
  expect(document.activeElement).toBe(tab('Claude'))
  press('ArrowUp')
  expect(document.activeElement).toBe(tab('Grok'))
  press('Home')
  expect(document.activeElement).toBe(tab('Claude'))
  press('End')
  expect(document.activeElement).toBe(tab('Grok'))
  // Moving focus only browses; nothing is picked until a click or Enter.
  expect(onSelect).not.toHaveBeenCalled()
})

it('leaves for the search on ArrowRight or Tab, and for the rows above from the first agent', () => {
  const { onLeaveUp } = renderRail()
  const search = screen.getByRole('textbox', { name: 'Search models' })
  tab('Codex').focus()
  press('ArrowRight')
  expect(document.activeElement).toBe(search)
  tab('Codex').focus()
  press('Tab')
  expect(document.activeElement).toBe(search)
  tab('Claude').focus()
  press('ArrowUp')
  expect(onLeaveUp).toHaveBeenCalledTimes(1)
  tab('Grok').focus()
  press('Tab', true)
  expect(onLeaveUp).toHaveBeenCalledTimes(2)
})

it('selects the clicked agent without moving focus out of the search', () => {
  const { onSelect } = renderRail()
  const search = screen.getByRole('textbox', { name: 'Search models' })
  search.focus()
  const grok = tab('Grok')
  expect(fireEvent.mouseDown(grok)).toBe(false)
  fireEvent.click(grok)
  expect(onSelect).toHaveBeenCalledWith('grok')
  expect(document.activeElement).toBe(search)
})

it('lets Tab move on when the pane has no usable search', () => {
  renderRail({ searchDisabled: true })
  tab('Codex').focus()
  expect(fireEvent.keyDown(tab('Codex'), { key: 'Tab' })).toBe(true)
  expect(fireEvent.keyDown(tab('Codex'), { key: 'ArrowRight' })).toBe(false)
})

it('hovering an agent shows its name but leaves the selection alone', async () => {
  const { onSelect } = renderRail()
  fireEvent.pointerMove(tab('Grok'), { pointerType: 'mouse' })
  fireEvent.mouseEnter(tab('Grok'))
  expect(await screen.findByRole('tooltip', {}, { timeout: 2000 })).toHaveProperty(
    'textContent',
    'Grok'
  )
  fireEvent.pointerLeave(tab('Grok'), { pointerType: 'mouse' })
  expect(onSelect).not.toHaveBeenCalled()
  expect(tab('Codex').getAttribute('aria-selected')).toBe('true')
  expect(tab('Grok').getAttribute('aria-selected')).toBe('false')
})

it('dims non-matching agents and marks every matching agent in a global search', () => {
  renderRail({ matchingAgents: ['claude', 'grok'] })
  expect(tab('Claude').dataset.match).toBe('true')
  expect(tab('Grok').dataset.match).toBe('true')
  expect(tab('Codex').dataset.dim).toBe('true')
})
