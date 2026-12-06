// @vitest-environment happy-dom

import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AgentLaunchPickerDropdown } from './AgentLaunchPickerDropdown'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'

afterEach(cleanup)

const AGENTS: readonly TuiAgent[] = [
  'claude',
  'claude-agent-teams',
  'codex',
  'cursor',
  'droid',
  'goose',
  'opencode',
  'kilo',
  'pi',
  'antigravity',
  'gemini',
  'grok',
  'aider',
  'mimo-code'
]

function makeEntry(agent: TuiAgent, extra: Partial<AgentPickerEntry> = {}): AgentPickerEntry {
  return {
    agent,
    label: agent,
    rows: [{ kind: 'cli', agent, chat: true }],
    surfaces: ['chat', 'terminal'],
    defaultSurface: 'chat',
    terminal: {},
    structured: {},
    catalog: {
      origin: 'probe',
      fetchedAt: 1,
      models: [{ id: 'model-1', label: 'Model 1', isDefault: true, efforts: [] }]
    },
    catalogRead: 'settled',
    ...extra
  }
}

const BLANK_TERMINAL = {
  id: 'blank',
  label: 'Blank Terminal',
  onSelect: () => {}
}

function renderDropdown(
  entries: AgentPickerEntry[],
  extra: Partial<React.ComponentProps<typeof AgentLaunchPickerDropdown>> = {}
) {
  return render(
    <TooltipProvider>
      <AgentLaunchPickerDropdown
        entries={entries}
        agent={entries[0]?.agent ?? null}
        draftScope={{}}
        blankTerminal={BLANK_TERMINAL}
        onPaneChange={() => {}}
        onPick={() => {}}
        onClose={() => {}}
        {...extra}
      />
    </TooltipProvider>
  )
}

it('keeps dropdown height bounded to the list cap regardless of harness rail count', () => {
  const few = renderDropdown(AGENTS.slice(0, 2).map((agent) => makeEntry(agent)))
  const fewHeight = few.container.querySelector<HTMLElement>('[data-agent-launch-picker]')?.style
    .height
  few.unmount()

  const many = renderDropdown(AGENTS.map((agent) => makeEntry(agent)))
  const picker = many.container.querySelector<HTMLElement>('[data-agent-launch-picker]')
  const rail = many.container.querySelector<HTMLElement>(
    '[role="tablist"][aria-orientation="vertical"]'
  )

  expect(fewHeight).toBe('calc(17rem + 92.25px)')
  expect(picker?.style.height).toBe('calc(17rem + 92.25px)')
  expect(rail?.querySelectorAll('[role="tab"]').length).toBe(15)
})

it('reserves footer room only for rows the picker can show while keeping height bounded', () => {
  const entries = AGENTS.map((agent, index) =>
    makeEntry(
      agent,
      index === 0 ? { keptSetup: { permissions: ['ask', 'full-access'] } } : undefined
    )
  )
  const withPermissions = renderDropdown(entries)
  expect(
    withPermissions.container.querySelector<HTMLElement>('[data-agent-launch-picker]')?.style.height
  ).toBe('calc(17rem + 133.25px)')
  withPermissions.unmount()

  const tabSelect = renderDropdown(
    AGENTS.map((agent) => makeEntry(agent)),
    { selectAgentOnTab: true }
  )
  expect(
    tabSelect.container.querySelector<HTMLElement>('[data-agent-launch-picker]')?.style.height
  ).toBe('calc(17rem + 41px)')
})
