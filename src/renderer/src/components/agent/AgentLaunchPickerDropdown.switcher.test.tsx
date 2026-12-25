// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '../../../../shared/agent-launch/picker/agent-launch-picker'
import { AgentLaunchPickerDropdown } from './AgentLaunchPickerDropdown'
import { agentLaunchSetupModelFilter } from './agent-launch-setup-option-rows'
import { TooltipProvider } from '../ui/tooltip'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '../ui/dropdown-menu'

afterEach(cleanup)

const MODELS = { claude: ['Opus 5.5', 'Sonnet 5.5'], codex: ['GPT-6.2-Sol', 'GPT-6.1 Terra'] }
const entry = (
  agent: 'claude' | 'codex' | 'opencode',
  label: string,
  extra?: Partial<AgentPickerEntry>
): AgentPickerEntry => ({
  agent,
  label,
  rows: [],
  surfaces: ['chat'],
  defaultSurface: 'chat',
  terminal: {},
  structured: {},
  catalog: {
    origin: 'probe',
    fetchedAt: 1,
    models:
      agent === 'opencode'
        ? [{ id: 'opencode-default', label: 'Default', isDefault: true, efforts: [] }]
        : MODELS[agent].map((id) => ({
            id,
            label: id,
            isDefault: false,
            isLegacy: id === 'GPT-6.1 Terra',
            efforts: []
          }))
  },
  catalogRead: 'settled',
  ...extra
})

const ENTRIES = [entry('claude', 'Claude'), entry('codex', 'Codex')]
const READY_ENTRIES = ENTRIES.map((item) => ({
  ...item,
  rows: [{ kind: 'chat' as const, agent: item.agent }]
}))
const search = () => document.querySelector<HTMLInputElement>('[cmdk-input]')!

function renderDropdown(props: {
  agent?: AgentPickerEntry['agent']
  keptAgent?: AgentPickerEntry['agent']
  value?: AgentPickerDraft
  variant?: 'launch' | 'switcher'
  inPopover?: boolean
  browseOnTab?: boolean
  entries?: AgentPickerEntry[]
  agentDisabledReason?: (entry: AgentPickerEntry) => string | null
  onPaneChange?: (agent: AgentPickerEntry['agent']) => void
  onPick?: (...args: unknown[]) => void
  onClose?: () => void
}) {
  render(
    <TooltipProvider>
      <AgentLaunchPickerDropdown
        entries={props.entries ?? ENTRIES}
        agent={props.agent ?? 'claude'}
        keptAgent={props.keptAgent}
        value={props.value}
        draftScope={{}}
        variant={props.variant}
        inPopover={props.inPopover}
        selectAgentOnTab={props.variant === 'switcher'}
        browseOnTab={props.browseOnTab}
        agentDisabledReason={props.agentDisabledReason}
        onPaneChange={props.onPaneChange ?? vi.fn()}
        onPick={props.onPick ?? vi.fn()}
        onClose={props.onClose ?? vi.fn()}
      />
    </TooltipProvider>
  )
}

it('keeps the launch picker identical to main when variant is omitted', async () => {
  renderDropdown({})
  expect(document.querySelector<HTMLElement>('[data-agent-launch-picker]')?.style.height).toContain(
    'calc(17rem +'
  )
  const selected = screen.getByRole('tab', { name: 'Claude' })
  const other = screen.getByRole('tab', { name: 'Codex' })
  for (const tab of [selected, other]) {
    expect(tab.className).toContain('size-[30px]')
    expect(tab.className).toContain('rounded-[8px]')
    expect(tab.className).toContain('mx-auto')
  }
  expect(selected.classList).toContain('bg-foreground/14')
  expect(other.className).toContain('text-muted-foreground')
  const rail = selected.closest('[role="tablist"]')?.parentElement
  const pane = rail?.nextElementSibling
  expect(rail?.classList).toContain('w-[46px]')
  expect(rail?.parentElement?.classList).toContain('pr-2')
  expect(rail?.parentElement?.classList).not.toContain('pl-2')
  expect(pane?.className).toMatch(/rounded-lg.*bg-muted\/55|bg-muted\/55.*rounded-lg/)
  expect(pane?.className).not.toContain('border-l')
  const input = search()
  expect(input.getAttribute('placeholder')).toBe('Search all agents & models…')
  expect(input.closest('[data-cmdk-input-wrapper]')?.className).toContain('bg-muted/70')
  const cmd = document.querySelector<HTMLElement>('[data-slot="command"]')
  expect(cmd?.className).toContain('[&_[cmdk-group]]:p-1')
  expect(cmd?.className).toContain('[&_[cmdk-item]]:h-8')
  await act(async () => fireEvent.change(input, { target: { value: 'GPT' } }))
  expect(rail?.classList).toContain('hidden')
  expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull()
  expect(document.querySelector('[data-legacy-tag]')).not.toBeNull()
})

it('keeps cmdk fuzzy subsequence matching with constant score in local setup search', () => {
  expect(agentLaunchSetupModelFilter('claude-opus-5-5', 'o55', ['Opus 5.5'])).toBe(1)
  expect(agentLaunchSetupModelFilter('gpt-6-sol', 'gpt-6-sol', ['GPT-6-Sol'])).toBe(1)
  expect(agentLaunchSetupModelFilter('gpt-6.2-sol', 'gpt-6-sol', ['GPT-6.2-Sol'])).toBe(1)
  expect(agentLaunchSetupModelFilter('claude-haiku-5-5', 'o55', ['Haiku 5.5'])).toBe(0)
})

it('draws 30px rounded rail tiles centered in the 40px rail in switcher variant', () => {
  renderDropdown({
    variant: 'switcher',
    entries: [...ENTRIES, entry('opencode', 'OpenCode', { surfaces: [] })]
  })
  const selected = screen.getByRole('tab', { name: 'Claude' })
  const other = screen.getByRole('tab', { name: 'Codex' })
  for (const tab of [selected, other]) {
    expect(tab.className).toContain('size-[30px]')
    expect(tab.className).toContain('rounded-[8px]')
    expect(tab.className).toContain('mx-auto')
    expect(tab.className).toContain('text-foreground')
    expect(tab.className).not.toMatch(/text-muted-foreground|opacity-40|opacity-60/)
  }
  expect(selected.classList).toContain('bg-foreground/14')
  expect(selected.className).not.toMatch(/w-full|rounded-r-none|rounded-l/)
  const rail = selected.closest('[role="tablist"]')?.parentElement
  expect(rail?.classList).toContain('w-10')
  expect(rail?.nextElementSibling?.className).toContain('border-l')
  expect(rail?.nextElementSibling?.className).not.toMatch(/bg-muted\/55|rounded-lg/)
})

it('opens on the running agent and keeps it on the rail when the host has no ready row for it', () => {
  renderDropdown({
    variant: 'switcher',
    agent: 'opencode',
    keptAgent: 'opencode',
    entries: [entry('opencode', 'OpenCode'), ...READY_ENTRIES]
  })
  expect(screen.getByRole('tab', { name: 'OpenCode' }).getAttribute('aria-selected')).toBe('true')
  expect(screen.getAllByRole('tab').map((tab) => tab.getAttribute('aria-label'))).toEqual([
    'OpenCode',
    'Claude',
    'Codex'
  ])
})

it('keeps a pending pick with no ready row on the rail while open on the running agent', () => {
  renderDropdown({
    variant: 'switcher',
    agent: 'opencode',
    keptAgent: 'claude',
    entries: [entry('opencode', 'OpenCode'), ...READY_ENTRIES]
  })
  expect(screen.getByRole('tab', { name: 'Claude' }).getAttribute('aria-selected')).toBe('true')
  expect(screen.getAllByRole('tab').map((tab) => tab.getAttribute('aria-label'))).toEqual([
    'OpenCode',
    'Claude',
    'Codex'
  ])
})

it('uses 36px full-bleed rows in a 216px whole-row list and 38px footer in switcher variant', async () => {
  renderDropdown({ variant: 'switcher' })
  const cmd = document.querySelector<HTMLElement>('[data-slot="command"]')
  expect(cmd?.className).toContain('[&_[cmdk-group]]:p-0')
  expect(cmd?.className).toContain('[&_[cmdk-item]]:h-9')
  expect(cmd?.className).toContain('[&_[cmdk-item]]:rounded-none')
  const railRow = document.querySelector<HTMLElement>('[data-agent-launch-setup]')?.parentElement
    ?.parentElement
  expect(railRow?.style.height).toBe('216px')
  const footer = document.querySelector<HTMLElement>(
    '[data-agent-launch-picker] > [data-agent-launch-setup] > div:last-child'
  )
  expect(footer?.className).toMatch(/h-\[38px\].*border-t|border-t.*h-\[38px\]/)
})

it('renders the 38px full-width search bar, clear button, and Legacy badge in switcher variant', async () => {
  renderDropdown({ variant: 'switcher' })
  const input = search()
  expect(input.getAttribute('placeholder')).toBe('Search all models and agents…')
  expect(input.getAttribute('aria-label')).toBe('Search all models and agents…')
  expect(input.className).toContain('text-[13px]')
  const wrap = input.closest('[data-cmdk-input-wrapper]')
  expect(wrap?.className).toMatch(/h-\[38px\].*border-b|border-b.*h-\[38px\]/)
  expect(wrap?.querySelector('svg')?.getAttribute('class')).toMatch(
    /size-3\.5.*opacity-50|opacity-50.*size-3\.5/
  )
  expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull()
  await act(async () => fireEvent.change(input, { target: { value: 'GPT' } }))
  const clear = screen.getByRole('button', { name: 'Clear search' })
  expect(clear.classList).toContain('size-5')
  expect(
    screen.getByRole('option', { name: /GPT.*6\.1 Terra/ }).querySelector('[data-legacy-tag]')
      ?.textContent
  ).toBe('Legacy')
  expect(
    screen.getByRole('option', { name: /GPT.*6\.2-Sol/ }).querySelector('[data-legacy-tag]')
  ).toBeNull()
  await act(async () => fireEvent.click(clear))
  expect(input.value).toBe('')
})

it('shows agent icon and model label on search rows without repeating the agent name', async () => {
  const antigravity = entry('claude', 'Antigravity', {
    agent: 'antigravity',
    catalog: {
      origin: 'probe',
      fetchedAt: 1,
      models: [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon', isDefault: false, efforts: [] }]
    }
  })
  renderDropdown({ variant: 'switcher', entries: [...ENTRIES, antigravity] })
  const input = search()

  await act(async () => fireEvent.change(input, { target: { value: 'agy neon' } }))
  const neonRow = screen.getByRole('option', { name: /Gemini 4 Neon/ })
  expect(neonRow.querySelector('svg, img')).not.toBeNull()
  expect(neonRow.textContent).toBe('Gemini 4 Neon')

  await act(async () => fireEvent.change(input, { target: { value: 'codex' } }))
  const codexModelRow = screen.getByRole('option', { name: /GPT-6\.2-Sol/ })
  expect(codexModelRow.querySelector('svg, img')).not.toBeNull()
  expect(codexModelRow.textContent).toBe('GPT-6.2-Sol')
})

it('disables locked rail agents with aria-disabled, blocks switching, and scopes search to enabled agents', async () => {
  const onPaneChange = vi.fn()
  const onPick = vi.fn()
  const reason = (item: AgentPickerEntry) =>
    item.agent === 'claude' ? null : 'Switching needs a newer version on Prod Box'
  renderDropdown({
    variant: 'switcher',
    agentDisabledReason: reason,
    onPaneChange,
    onPick
  })

  const activeTab = screen.getByRole('tab', { name: 'Claude' })
  const lockedTab = screen.getByRole('tab', { name: 'Codex' })
  expect(activeTab.getAttribute('aria-disabled')).toBeNull()
  expect(activeTab.getAttribute('aria-description')).toBeNull()
  expect(lockedTab.getAttribute('aria-disabled')).toBe('true')
  expect(lockedTab.getAttribute('aria-description')).toBe(
    'Switching needs a newer version on Prod Box'
  )
  expect(lockedTab.hasAttribute('disabled')).toBe(false)

  await act(async () => {
    fireEvent.pointerDown(lockedTab, { pointerType: 'mouse', button: 0 })
    fireEvent.click(lockedTab)
  })
  expect(onPaneChange).not.toHaveBeenCalled()
  expect(onPick).not.toHaveBeenCalled()
  expect(activeTab.getAttribute('aria-selected')).toBe('true')
  expect(screen.getByRole('tooltip').textContent).toBe(
    'Switching needs a newer version on Prod Box'
  )

  const input = search()
  expect(input.getAttribute('placeholder')).toBe('Search models…')
  await act(async () => fireEvent.change(input, { target: { value: 'GPT' } }))
  expect(screen.queryByRole('option', { name: /GPT-6\.2-Sol/ })).toBeNull()
  await act(async () => fireEvent.change(input, { target: { value: 'Opus' } }))
  expect(screen.getByRole('option', { name: /Opus 5\.5/ })).toBeTruthy()
})

it('commits on rail click for switcher variant without browseOnTab, and only browses when browseOnTab is set', async () => {
  const onPick = vi.fn()
  renderDropdown({ variant: 'switcher', onPick })
  await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Codex' })))
  expect(onPick).toHaveBeenCalledWith('codex')

  cleanup()
  const onBrowsePick = vi.fn()
  renderDropdown({
    variant: 'switcher',
    browseOnTab: true,
    entries: [...ENTRIES, entry('opencode', 'OpenCode', { surfaces: [] })],
    onPick: onBrowsePick
  })
  await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'OpenCode' })))
  expect(onBrowsePick).not.toHaveBeenCalled()
  const uninstalledFooter = document.querySelector<HTMLElement>(
    '[data-agent-launch-picker] > [data-agent-launch-setup] > div:last-child'
  )
  expect(uninstalledFooter?.childElementCount).toBeGreaterThan(0)
  expect(screen.getByRole('slider', { name: 'Effort' }).getAttribute('aria-disabled')).toBe('true')

  await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Codex' })))
  expect(onBrowsePick).not.toHaveBeenCalled()
  expect(document.querySelector('[data-agent-launch-setup] [data-current="true"]')).toBeNull()
  const footer = document.querySelector<HTMLElement>(
    '[data-agent-launch-picker] > [data-agent-launch-setup] > div:last-child'
  )
  expect(footer?.childElementCount).toBeGreaterThan(0)
  expect(screen.getByRole('slider', { name: 'Effort' })).toBeTruthy()

  await act(async () => fireEvent.change(search(), { target: { value: 'Codex' } }))
  await act(async () => fireEvent.keyDown(search(), { key: 'Enter' }))
  expect(onBrowsePick).not.toHaveBeenCalled()
  expect(search().value).toBe('')
})

it('keeps typing focus in search across a rail switch, and on the tab when switched by keyboard', async () => {
  renderDropdown({ variant: 'switcher', browseOnTab: true })
  search().focus()
  await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Codex' })))
  expect(document.activeElement).toBe(search())

  const claude = screen.getByRole('tab', { name: 'Claude' })
  claude.focus()
  await act(async () => fireEvent.click(claude))
  expect(document.activeElement).toBe(claude)
})

it('does not crash when rendered with empty entries under React Compiler', () => {
  renderDropdown({ entries: [] })
  expect(document.querySelector('[data-agent-launch-picker]')).toBeNull()
  cleanup()
  renderDropdown({ variant: 'switcher', inPopover: true, entries: [] })
  expect(screen.getByRole('status')).toBeTruthy()
  expect(document.querySelector('[data-agent-launch-picker]')).toBeNull()
  cleanup()
  render(
    <TooltipProvider>
      <DropdownMenu open modal={false}>
        <DropdownMenuTrigger>Open</DropdownMenuTrigger>
        <DropdownMenuContent>
          <AgentLaunchPickerDropdown
            entries={[]}
            agent="claude"
            draftScope={{}}
            variant="switcher"
            selectAgentOnTab
            choices={[{ id: 'default', label: 'Use chat default', onSelect: vi.fn() }]}
            onPaneChange={vi.fn()}
            onPick={vi.fn()}
            onClose={vi.fn()}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </TooltipProvider>
  )
  expect(screen.getByRole('menuitem', { name: 'Use chat default' })).toBeTruthy()
})

const CLAUDE_CATALOG_MODELS = [
  {
    id: 'claude-sonnet-5-5',
    label: 'Sonnet 5.5',
    resolvedModel: 'claude-sonnet-5-5',
    isDefault: true
  },
  { id: 'claude-opus-5-6', label: 'Opus 5.6', resolvedModel: 'claude-opus-5-6', isDefault: false },
  {
    id: 'claude-fable-5-2',
    label: 'Fable 5.2',
    resolvedModel: 'claude-fable-5-2',
    isDefault: false
  },
  {
    id: 'claude-haiku-4-5',
    label: 'Haiku 4.5',
    resolvedModel: 'claude-haiku-4-5',
    isDefault: false
  },
  // Covered short alias stays hidden while browsing.
  { id: 'sonnet', label: 'Sonnet', resolvedModel: 'claude-sonnet-5-5', isDefault: false },
  // Interleaved older releases verify exact family-grouped expanded order.
  { id: 'claude-opus-4-6', label: 'Opus 4.6', resolvedModel: 'claude-opus-4-6', isDefault: false },
  {
    id: 'claude-sonnet-4-6',
    label: 'Sonnet 4.6',
    resolvedModel: 'claude-sonnet-4-6',
    isDefault: false
  },
  { id: 'claude-haiku-4-0', label: 'Haiku 4', resolvedModel: 'claude-haiku-4-0', isDefault: false },
  {
    id: 'claude-sonnet-4-5',
    label: 'Sonnet 4.5',
    resolvedModel: 'claude-sonnet-4-5',
    isDefault: false
  }
] as const

const claudeSwitcherEntries = (): AgentPickerEntry[] => [
  {
    agent: 'claude',
    label: 'Claude',
    rows: [],
    surfaces: ['chat'],
    defaultSurface: 'chat',
    terminal: {},
    structured: { model: 'claude-sonnet-5-5' },
    catalog: {
      origin: 'probe',
      fetchedAt: 1,
      models: CLAUDE_CATALOG_MODELS.map((model) => ({
        ...model,
        efforts: [
          { value: 'low', label: 'Low' },
          { value: 'medium', label: 'Medium' },
          { value: 'high', label: 'High' }
        ]
      }))
    },
    catalogRead: 'settled'
  },
  entry('codex', 'Codex')
]

it('lists all chat switcher models in one flat scrollable list while keeping Settings and launch pickers folded', async () => {
  const entries = claudeSwitcherEntries()
  renderDropdown({
    variant: 'switcher',
    browseOnTab: true,
    entries,
    value: { agent: 'claude', surface: 'chat', choices: { model: 'claude-sonnet-5-5' } }
  })

  expect(document.querySelector('[cmdk-item][data-value="__legacy__"]')).toBeNull()
  expect(screen.queryByText(/More models|Fewer models/)).toBeNull()
  expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
    'Sonnet 5.5',
    'Opus 5.6',
    'Fable 5.2',
    'Haiku 4.5',
    'Sonnet 4.6',
    'Sonnet 4.5',
    'Opus 4.6',
    'Haiku 4'
  ])
  expect(document.querySelector('[data-legacy-tag]')).toBeNull()

  // Search still orders current before legacy and marks legacy rows with the Legacy tag.
  await act(async () => fireEvent.change(search(), { target: { value: 'Haiku' } }))
  const haikuRows = screen.getAllByRole('option')
  expect(haikuRows.map((option) => option.textContent)).toEqual(['Haiku 4.5', 'Haiku 4Legacy'])
  expect(haikuRows[0].querySelector('[data-legacy-tag]')).toBeNull()
  expect(haikuRows[1].querySelector('[data-legacy-tag]')?.textContent).toBe('Legacy')

  // Bot Settings (variant="switcher" without browseOnTab) keeps folding behind More models.
  cleanup()
  renderDropdown({
    variant: 'switcher',
    entries,
    value: { agent: 'claude', surface: 'chat', choices: { model: 'claude-sonnet-5-5' } }
  })
  expect(document.querySelector('[cmdk-item][data-value="__legacy__"]')).not.toBeNull()
  expect(screen.getByText('More models (4)')).toBeTruthy()

  // Launch picker (non-switcher) keeps folding behind More models.
  cleanup()
  renderDropdown({
    entries,
    value: { agent: 'claude', surface: 'chat', choices: { model: 'claude-sonnet-5-5' } }
  })
  expect(document.querySelector('[cmdk-item][data-value="__legacy__"]')).not.toBeNull()
  expect(screen.getByText('More models (4)')).toBeTruthy()
})

it('reaches and picks the last older model by keyboard and mouse, and highlights it on reopen', async () => {
  const entries = claudeSwitcherEntries()
  const onPick = vi.fn()
  const onClose = vi.fn()
  renderDropdown({
    variant: 'switcher',
    browseOnTab: true,
    entries,
    value: { agent: 'claude', surface: 'chat', choices: { model: 'claude-sonnet-5-5' } },
    onPick,
    onClose
  })

  // Keyboard: walk straight from current row 1 to the last older row without any fold stop.
  const input = search()
  input.focus()
  for (let step = 0; step < 7; step++) {
    await act(async () => fireEvent.keyDown(input, { key: 'ArrowDown' }))
  }
  const lastRow = screen.getByRole('option', { name: 'Haiku 4' })
  expect(lastRow.getAttribute('data-selected')).toBe('true')
  await act(async () => fireEvent.keyDown(input, { key: 'Enter' }))
  expect(onPick).toHaveBeenLastCalledWith(
    'claude',
    expect.objectContaining({ choices: expect.objectContaining({ model: 'claude-haiku-4-0' }) }),
    entries[0],
    'chat',
    false,
    true
  )
  expect(onClose).toHaveBeenCalledTimes(1)

  // Mouse click on the last older model commits it directly.
  onPick.mockClear()
  await act(async () => fireEvent.click(lastRow))
  expect(onPick).toHaveBeenLastCalledWith(
    'claude',
    expect.objectContaining({ choices: expect.objectContaining({ model: 'claude-haiku-4-0' }) }),
    entries[0],
    undefined,
    false,
    true
  )

  // Reopen with the last older model selected: highlighted, current, scrolled into view, effort intact.
  cleanup()
  const scrollIntoView = vi.spyOn(HTMLElement.prototype, 'scrollIntoView')
  try {
    renderDropdown({
      variant: 'switcher',
      browseOnTab: true,
      entries,
      value: {
        agent: 'claude',
        surface: 'chat',
        choices: { model: 'claude-haiku-4-0', options: { effort: 'high' } }
      }
    })
    const reopenedLast = screen.getByRole('option', { name: 'Haiku 4' })
    expect(reopenedLast.getAttribute('data-current')).toBe('true')
    expect(reopenedLast.getAttribute('data-selected')).toBe('true')
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
    expect(screen.getByRole('slider', { name: 'Effort' }).getAttribute('aria-valuetext')).toBe(
      'High'
    )
  } finally {
    scrollIntoView.mockRestore()
  }
})
