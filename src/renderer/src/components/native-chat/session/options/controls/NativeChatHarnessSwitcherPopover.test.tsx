// @vitest-environment happy-dom

import { Profiler, useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import type {
  SessionOptionDescriptor,
  SessionOptionsSurface
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { NativeChatSessionOptionPickers } from './NativeChatSessionOptionPickers'
import { NativeChatSessionOptionPickerTrigger } from './NativeChatSessionOptionPickerTrigger'
import { HarnessPendingSwitchNotice } from './HarnessPendingSwitchNotice'
import { TooltipProvider } from '../../../../ui/tooltip'
import { Popover } from '../../../../ui/popover'
import type { NativeChatHarnessSwitchControl } from '../structured/use-native-chat-harness-switch'

// The switcher renders only while agent switching is released.
vi.mock(
  '../../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => true })
)

afterEach(cleanup)

const MODELS = {
  claude: ['Opus 5.5', 'Sonnet 5.5'],
  codex: ['GPT-6.2-Sol', 'GPT-6.1 Terra'],
  grok: ['Grok 4.7', 'Grok 4.6']
} as const
// Each agent's checked model is not its first row; Grok has none.
const CHECKED = { claude: 'Sonnet 5.5', codex: 'GPT-6.1 Terra', grok: undefined }
const noop = () => {}

function entry(agent: keyof typeof MODELS, label: string): AgentPickerEntry {
  return {
    agent,
    label,
    rows: [],
    surfaces: ['chat'],
    defaultSurface: 'chat',
    terminal: {},
    structured: CHECKED[agent] ? { model: CHECKED[agent] } : {},
    catalog: {
      origin: 'probe',
      fetchedAt: 1,
      models: MODELS[agent].map((id) => ({
        id,
        label: id,
        isDefault: id === CHECKED[agent],
        efforts: []
      }))
    },
    catalogRead: 'settled'
  }
}

function modelOption(current: string, choices: readonly string[]): SessionOptionDescriptor {
  return {
    id: 'model',
    category: 'model',
    label: 'Model',
    transport: 'agent-session',
    // A switched-to session reports nothing until it starts.
    settable: choices.length > 0,
    valueSource: 'reported',
    kind: {
      type: 'select',
      currentValue: current,
      choices: choices.map((value) => ({ value, label: value }))
    }
  }
}

const NO_OPTIONS: SessionOptionDescriptor[] = []
const NO_OVERRIDES: Partial<SessionOptionDescriptor> = {}
const ENTRIES = [entry('claude', 'Claude'), entry('codex', 'Codex'), entry('grok', 'Grok')]

function Harness({
  onCommitRows,
  onSwitch = noop,
  entries = ENTRIES,
  staged,
  options = NO_OPTIONS,
  setOption,
  picked = null,
  accept = true,
  pickerRequest,
  lateOptions = NO_OPTIONS,
  working = false,
  cliUpdate,
  liveModel = NO_OVERRIDES
}: {
  /** Overrides on the running agent's model option (read-only, an action). */
  liveModel?: Partial<SessionOptionDescriptor>
  cliUpdate?: SessionOptionsSurface['cliUpdate']
  /** A working chat stages a pick of another agent for the next message instead of switching. */
  working?: boolean
  pickerRequest?: { id: string; consume: () => void }
  /** Options the session reports after the picker opened. */
  lateOptions?: SessionOptionDescriptor[]
  onCommitRows: (rows: string) => void
  onSwitch?: (agent: string, options?: Readonly<Record<string, string>>) => void
  /** A saved pick of another agent, as the composer reports it. */
  picked?: NativeChatHarnessSwitchControl['pendingSwitch']
  /** False: the host refuses every switch. */
  accept?: boolean
  entries?: AgentPickerEntry[]
  staged?: NativeChatHarnessSwitchControl['pickedTargetSelection']
  options?: SessionOptionDescriptor[]
  setOption?: SessionOptionsSurface['setOption']
}) {
  const [state, setState] = useState({
    agent: 'claude',
    snapshot: [{ ...modelOption('Sonnet 5.5', MODELS.claude), ...liveModel }, ...options]
  })
  // A pick of the running agent clears a saved pick of another, as the composer draft does.
  const [pick, setPick] = useState(picked)
  const snapshot = [...state.snapshot, ...lateOptions]
  const surface: SessionOptionsSurface = {
    ...(cliUpdate ? { cliUpdate } : {}),
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    setOption: setOption ?? (async () => ({ ok: true, snapshot: state.snapshot })),
    invokeAction: async () => ({ ok: true, snapshot: state.snapshot })
  }
  const harnessSwitch: NativeChatHarnessSwitchControl = {
    activeAgent: state.agent,
    selectedAgent: staged?.agent ?? pick?.agent ?? state.agent,
    pendingSwitch: pick,
    ...(staged ? { pickedTargetSelection: staged } : {}),
    switching: false,
    entries,
    // An idle chat switches at once, before the new session reports its options.
    switchTo: async (agent, switchOptions) => {
      onSwitch(agent, switchOptions)
      if (!accept) {
        return false
      }
      if (pick && agent === state.agent) {
        setPick(null)
        return true
      }
      if (working) {
        setPick(agent === state.agent ? null : { agent })
        return true
      }
      setState({ agent, snapshot: [modelOption('', [])] })
      return true
    }
  }
  return (
    <TooltipProvider>
      <Profiler
        id="switcher"
        onRender={() =>
          onCommitRows(
            [...document.querySelectorAll('[data-agent-launch-picker] [cmdk-item]')]
              .map(
                (row) =>
                  (row.getAttribute('data-selected') === 'true' ? '*' : '') +
                  row.textContent?.trim()
              )
              .join('|')
          )
        }
      >
        <NativeChatSessionOptionPickers
          surface={surface}
          snapshot={snapshot}
          isWorking={false}
          harnessSwitch={harnessSwitch}
          pickerRequest={pickerRequest}
          defaultOpen
        />
      </Profiler>
    </TooltipProvider>
  )
}

// Each commit as its rows and highlighted row. cmdk registers a row's value just before paint, so a
// fresh row can be unhighlighted for one commit; it must never highlight any row but the checked one.
const commitOf = (rows: string) => ({
  rows: rows.replaceAll('*', ''),
  highlighted: rows
    .split('|')
    .find((row) => row.startsWith('*'))
    ?.slice(1)
})

function expectOnlyList(commits: string[], agent: keyof typeof MODELS) {
  expect(commits.length).toBeGreaterThan(0)
  for (const commit of commits.map(commitOf)) {
    expect(commit.rows).toBe(MODELS[agent].join('|'))
    expect([undefined, CHECKED[agent]]).toContain(commit.highlighted)
  }
  expect(commitOf(commits.at(-1)!).highlighted).toBe(CHECKED[agent])
}

it('opens and switches agents with only the target list and its checked row highlighted', async () => {
  const commits: string[] = []
  render(<Harness onCommitRows={(rows) => commits.push(rows)} />)
  expectOnlyList(
    commits.filter((rows) => rows),
    'claude'
  )

  for (const [tab, agent] of [
    ['Codex', 'codex'],
    ['Grok', 'grok'],
    ['Claude', 'claude']
  ] as const) {
    const before = commits.length
    await act(async () => {
      fireEvent.click(screen.getByRole('tab', { name: tab }))
    })
    expectOnlyList(commits.slice(before), agent)
  }
  expect(document.body.textContent).not.toMatch(/No models|Available after|Loading models/)
})

it('picks the highlighted cross-agent search result with Enter', async () => {
  const onSwitch = vi.fn()
  render(<Harness onCommitRows={() => {}} onSwitch={onSwitch} />)

  const search = screen.getByPlaceholderText('Search all models and agents')
  await act(async () => {
    fireEvent.change(search, { target: { value: 'GPT-6.1 Terra' } })
  })
  expect(screen.getByRole('option', { name: /GPT.*6\.1 Terra.*Codex/ })).toBeTruthy()

  await act(async () => {
    fireEvent.keyDown(search, { key: 'Enter' })
  })
  expect(onSwitch).toHaveBeenCalledWith('codex', { model: 'GPT-6.1 Terra' })
})

it("opens on the live chat's own models at once while its catalog loads", () => {
  const commits: string[] = []
  const loading = { ...entry('claude', 'Claude'), catalogRead: 'pending' as const }
  const verbose: SessionOptionDescriptor = {
    id: 'verbose',
    label: 'Verbose',
    transport: 'agent-session',
    settable: true,
    valueSource: 'reported',
    kind: { type: 'boolean', currentValue: false }
  }
  const view = render(
    <Harness onCommitRows={(rows) => commits.push(rows)} entries={[loading]} options={[verbose]} />
  )
  const picker = document.querySelector<HTMLElement>('[data-agent-launch-picker]')
  expect(picker?.hasAttribute('data-picker-loading')).toBe(false)
  expect(document.querySelectorAll('[data-option-id="verbose"]')).toHaveLength(1)
  expect(commitOf(commits.at(-1) ?? '').rows).toBe(MODELS.claude.join('|'))
  // The catalog landing keeps the same list and its typed search for the rest of this open.
  const search = screen.getByRole('combobox')
  fireEvent.change(search, { target: { value: 'opus' } })
  view.rerender(<Harness onCommitRows={(rows) => commits.push(rows)} options={[verbose]} />)
  expect(screen.getByRole<HTMLInputElement>('combobox').value).toBe('opus')
})

it("reopens on the running agent's pane while a saved pick's models load, its pick kept", async () => {
  const commits: string[] = []
  const picked = { agent: 'codex' }
  const loading = [ENTRIES[0], { ...entry('codex', 'Codex'), catalogRead: 'pending' as const }]
  const view = render(
    <Harness onCommitRows={(rows) => commits.push(rows)} entries={loading} picked={picked} />
  )
  const picker = document.querySelector<HTMLElement>('[data-agent-launch-picker]')
  expect(picker?.hasAttribute('data-picker-loading')).toBe(false)
  expect(commitOf(commits.at(-1) ?? '').rows).toBe(MODELS.claude.join('|'))
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy()
  // Clicking the running agent's tab, already shown, keeps the pick.
  await act(async () => {
    fireEvent.click(screen.getByRole('tab', { name: 'Claude' }))
  })
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy()
  // The pick is a rail click away once its models land.
  view.rerender(<Harness onCommitRows={(rows) => commits.push(rows)} picked={picked} />)
  await act(async () => {
    fireEvent.click(screen.getByRole('tab', { name: 'Codex' }))
  })
  expect(commitOf(commits.at(-1) ?? '').rows).toBe(MODELS.codex.join('|'))
})

it("reopens a staged pick of another agent on its staged model, not that agent's default", () => {
  const commits: string[] = []
  render(
    <Harness
      onCommitRows={(rows) => commits.push(rows)}
      staged={{ agent: 'codex', options: { model: 'GPT-6.2-Sol' } }}
    />
  )
  expect(commitOf(commits.at(-1) ?? '').rows).toBe(MODELS.codex.join('|'))
  expect(commitOf(commits.at(-1) ?? '').highlighted).toBe('GPT-6.2-Sol')
})

it('returns a live option to the host value when the host refuses the write', async () => {
  let refuse: (error: Error) => void = noop
  const fast: SessionOptionDescriptor = {
    id: 'fastMode',
    label: 'Fast',
    transport: 'agent-session',
    settable: true,
    valueSource: 'reported',
    kind: { type: 'boolean', currentValue: false }
  }
  const claude = entry('claude', 'Claude')
  const catalog = claude.catalog.origin === 'probe' ? claude.catalog : undefined
  const fastClaude: AgentPickerEntry = {
    ...claude,
    catalog: {
      origin: 'probe',
      fetchedAt: 1,
      models: (catalog?.models ?? []).map((model) => ({ ...model, supportsFastMode: true }))
    }
  }
  render(
    <Harness
      onCommitRows={noop}
      entries={[fastClaude]}
      options={[fast]}
      setOption={() =>
        new Promise((_, reject) => {
          refuse = reject
        })
      }
    />
  )
  // The disabled twin only reserves the chip's width.
  const fastToggle = (): HTMLElement =>
    screen
      .getAllByRole('button', { name: /Fast/ })
      .find((button) => !button.hasAttribute('disabled'))!
  const toggle = fastToggle()
  await act(async () => {
    fireEvent.click(toggle)
  })
  expect(toggle.getAttribute('data-state')).toBe('on')
  await act(async () => {
    refuse(new Error('refused'))
  })
  expect(fastToggle().getAttribute('data-state')).toBe('off')
})

it("reopens on the saved pick of another agent, not that agent's default", () => {
  const commits: string[] = []
  render(
    <Harness
      onCommitRows={(rows) => commits.push(rows)}
      picked={{ agent: 'codex', model: 'GPT-6.2-Sol' }}
    />
  )
  expect(commitOf(commits.at(-1) ?? '').rows).toBe(MODELS.codex.join('|'))
  expect(commitOf(commits.at(-1) ?? '').highlighted).toBe('GPT-6.2-Sol')
})

it("drops another agent's pick when the running agent's model is picked", async () => {
  const onSwitch = vi.fn()
  const setOption = vi.fn(async () => ({ ok: true as const, snapshot: [] }))
  render(
    <Harness
      onCommitRows={noop}
      onSwitch={onSwitch}
      setOption={setOption}
      picked={{ agent: 'codex', model: 'GPT-6.2-Sol' }}
    />
  )
  const search = screen.getByPlaceholderText('Search all models and agents')
  await act(async () => {
    fireEvent.change(search, { target: { value: 'Opus 5.5' } })
  })
  await act(async () => {
    fireEvent.keyDown(search, { key: 'Enter' })
  })
  expect(onSwitch).toHaveBeenCalledWith('claude', undefined)
  expect(setOption).toHaveBeenCalledWith('model', 'Opus 5.5')
})

it('keeps the picker open when the host refuses a pick', async () => {
  const onSwitch = vi.fn()
  render(<Harness onCommitRows={noop} onSwitch={onSwitch} accept={false} />)
  const search = screen.getByPlaceholderText('Search all models and agents')
  await act(async () => {
    fireEvent.change(search, { target: { value: 'GPT-6.1 Terra' } })
  })
  await act(async () => {
    fireEvent.keyDown(search, { key: 'Enter' })
  })
  expect(onSwitch).toHaveBeenCalledWith('codex', { model: 'GPT-6.1 Terra' })
  expect(document.querySelector('[data-agent-launch-picker]')).not.toBeNull()
})

it("clears the search when a mouse pick shows another agent's pane", async () => {
  const commits: string[] = []
  render(<Harness onCommitRows={(rows) => commits.push(rows)} />)
  const search = screen.getByPlaceholderText('Search all models and agents')
  await act(async () => {
    fireEvent.change(search, { target: { value: 'GPT-6.1 Terra' } })
  })
  await act(async () => {
    fireEvent.click(screen.getByRole('option', { name: /GPT.*6\.1 Terra.*Codex/ }))
  })
  expect(screen.getByPlaceholderText<HTMLInputElement>('Search all models and agents').value).toBe(
    ''
  )
  expect(commitOf(commits.at(-1) ?? '').rows).toBe(MODELS.codex.join('|'))
  // The rail marks matches only while a query is typed.
  expect(document.querySelector('[data-match]')).toBeNull()
})

it("focuses a slash command's option on a cold open, once its control renders", async () => {
  const effort: SessionOptionDescriptor = {
    id: 'effort',
    category: 'thought_level',
    label: 'Effort',
    transport: 'agent-session',
    settable: true,
    valueSource: 'reported',
    kind: {
      type: 'select',
      currentValue: 'high',
      choices: [
        { value: 'low', label: 'Low' },
        { value: 'high', label: 'High' }
      ]
    }
  }
  const loading = { ...entry('claude', 'Claude'), catalogRead: 'pending' as const }
  await act(async () => {
    render(
      <Harness
        onCommitRows={noop}
        entries={[loading]}
        options={[effort]}
        pickerRequest={{ id: 'effort', consume: noop }}
      />
    )
  })
  expect(document.activeElement?.closest('[data-option-id="effort"]')).toBeTruthy()
})

const EFFORT: SessionOptionDescriptor = {
  id: 'effort',
  category: 'thought_level',
  label: 'Effort',
  transport: 'agent-session',
  settable: true,
  valueSource: 'reported',
  kind: {
    type: 'select',
    currentValue: 'high',
    choices: [
      { value: 'low', label: 'Low' },
      { value: 'high', label: 'High' }
    ]
  }
}

it('keeps the session list and its typed search when agents arrive after a cold open', () => {
  const view = render(<Harness onCommitRows={noop} entries={[]} />)
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'opus' } })
  // The live agent's entry arrives with its models still loading, then they land.
  const loading = { ...entry('claude', 'Claude'), catalogRead: 'pending' as const }
  view.rerender(<Harness onCommitRows={noop} entries={[loading]} />)
  view.rerender(<Harness onCommitRows={noop} />)
  expect(screen.getByRole<HTMLInputElement>('combobox').value).toBe('opus')
})

it('clears the search when Cancel returns the pane to the running agent', async () => {
  render(<Harness onCommitRows={noop} picked={{ agent: 'codex' }} />)
  await act(async () => {
    fireEvent.change(screen.getByPlaceholderText('Search all models and agents'), {
      target: { value: 'GPT' }
    })
  })
  expect(document.querySelector('[data-match]')).toBeTruthy()
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  })
  expect(document.querySelector('[data-match]')).toBeNull()
})

it("keeps a staged chat-only level when a search result's agent defaults to the terminal", async () => {
  const onSwitch = vi.fn()
  const base = entry('codex', 'Codex')
  const models = base.catalog.origin === 'probe' ? base.catalog.models : []
  const terminalCodex: AgentPickerEntry = {
    ...base,
    surfaces: ['chat', 'terminal'],
    defaultSurface: 'terminal',
    catalog: {
      origin: 'probe',
      fetchedAt: 1,
      models: models.map((model) => ({
        ...model,
        efforts: [{ value: 'high', label: 'High' }],
        chatEfforts: [{ value: 'ultra', label: 'Ultra' }]
      }))
    }
  }
  render(
    <Harness
      onCommitRows={noop}
      onSwitch={onSwitch}
      entries={[ENTRIES[0], terminalCodex]}
      picked={{ agent: 'codex', model: 'GPT-6.2-Sol', effort: 'ultra' }}
    />
  )
  await act(async () => {
    fireEvent.change(screen.getByPlaceholderText('Search all models and agents'), {
      target: { value: 'GPT-6.1 Terra' }
    })
  })
  await act(async () => {
    fireEvent.click(screen.getByRole('option', { name: /GPT.*6\.1 Terra.*Codex/ }))
  })
  expect(onSwitch).toHaveBeenCalledWith(
    'codex',
    expect.objectContaining({ model: 'GPT-6.1 Terra', effort: 'ultra' })
  )
})

it("chooses the live chat's list again when it returns from another agent's pane", async () => {
  const loading = { ...entry('claude', 'Claude'), catalogRead: 'pending' as const }
  render(
    <Harness
      onCommitRows={noop}
      entries={[loading, entry('codex', 'Codex')]}
      picked={{ agent: 'codex' }}
    />
  )
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  })
  expect(screen.getByPlaceholderText('Search Claude models…')).toBeTruthy()
})

it("keeps a requested option's focus when the pane's search mounts after it", async () => {
  const base = entry('claude', 'Claude')
  const models = base.catalog.origin === 'probe' ? base.catalog.models : []
  const withEfforts: AgentPickerEntry = {
    ...base,
    catalog: {
      origin: 'probe',
      fetchedAt: 1,
      models: models.map((model) => ({
        ...model,
        efforts: [
          { value: 'low', label: 'Low' },
          { value: 'high', label: 'High' }
        ]
      }))
    }
  }
  await act(async () => {
    render(
      <Harness
        onCommitRows={noop}
        entries={[withEfforts]}
        options={[EFFORT]}
        pickerRequest={{ id: 'effort', consume: noop }}
      />
    )
  })
  expect(document.activeElement?.closest('[data-option-id="effort"]')).toBeTruthy()
})

it('keeps the session list and its search when a running CLI update finishes', () => {
  const update: SessionOptionsSurface['cliUpdate'] = {
    agent: 'claude',
    models: [],
    runnable: true,
    phase: 'running',
    start: noop,
    openFailure: noop
  }
  const view = render(<Harness onCommitRows={noop} cliUpdate={update} />)
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'opus' } })
  view.rerender(<Harness onCommitRows={noop} />)
  expect(screen.getByRole<HTMLInputElement>('combobox').value).toBe('opus')
})

it("gives the live pane's search focus after Cancel on a slash-opened picker", async () => {
  const request = { id: 'effort', consume: noop }
  render(<Harness onCommitRows={noop} pickerRequest={request} working />)
  await act(async () => {
    fireEvent.click(screen.getByRole('tab', { name: 'Codex' }))
  })
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  })
  expect(document.activeElement?.matches('[cmdk-input]')).toBe(true)
})

it("gives the live chat's session list focus after Cancel on a cold slash-opened picker", async () => {
  const request = { id: 'effort', consume: noop }
  const loading = { ...entry('claude', 'Claude'), catalogRead: 'pending' as const }
  render(
    <Harness
      onCommitRows={noop}
      entries={[loading, entry('codex', 'Codex')]}
      pickerRequest={request}
      working
    />
  )
  await act(async () => {
    fireEvent.click(screen.getByRole('tab', { name: 'Codex' }))
  })
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  })
  expect(document.activeElement?.matches('[cmdk-input]')).toBe(true)
})

it('keeps the session list once a CLI update noticed after opening shows it', () => {
  const update: SessionOptionsSurface['cliUpdate'] = {
    agent: 'claude',
    models: [],
    runnable: true,
    phase: 'running',
    start: noop,
    openFailure: noop
  }
  const view = render(<Harness onCommitRows={noop} />)
  view.rerender(<Harness onCommitRows={noop} cliUpdate={update} />)
  fireEvent.change(screen.getByPlaceholderText('Search Claude models…'), {
    target: { value: 'opus' }
  })
  view.rerender(<Harness onCommitRows={noop} />)
  expect(screen.getByPlaceholderText<HTMLInputElement>('Search Claude models…').value).toBe('opus')
})

it('opens on the running agent when a saved pick is not listed, keeping its pick', async () => {
  render(<Harness onCommitRows={noop} entries={[ENTRIES[0]]} picked={{ agent: 'codex' }} />)
  // It opens on the running agent; the rail keeps the Tab order.
  expect(screen.getByRole('tab', { name: 'Claude' }).tabIndex).toBe(0)
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy()
})

it('keeps a typed search and its focus when a CLI update is noticed, until the query clears', async () => {
  const update: SessionOptionsSurface['cliUpdate'] = {
    agent: 'claude',
    models: [],
    runnable: true,
    phase: 'idle',
    start: noop,
    openFailure: noop
  }
  const view = render(<Harness onCommitRows={noop} />)
  const search = screen.getByPlaceholderText<HTMLInputElement>('Search all models and agents')
  await act(async () => {
    fireEvent.change(search, { target: { value: 'opus' } })
  })
  act(() => search.focus())
  view.rerender(<Harness onCommitRows={noop} cliUpdate={update} />)
  expect(screen.getByPlaceholderText<HTMLInputElement>('Search all models and agents').value).toBe(
    'opus'
  )
  expect(document.activeElement).toBe(search)
  // Cleared, the session list shows the update.
  await act(async () => {
    fireEvent.change(search, { target: { value: '' } })
  })
  view.rerender(<Harness onCommitRows={noop} cliUpdate={update} />)
  expect(screen.getByPlaceholderText('Search Claude models…')).toBeTruthy()
})

it('says a pick waits for the next message only while a send would switch, not steer', () => {
  const pick = (nextSendSteers: boolean): NativeChatHarnessSwitchControl => ({
    activeAgent: 'claude',
    selectedAgent: 'codex',
    pendingSwitch: { agent: 'codex' },
    switching: false,
    switchTo: async () => true,
    nextSendSteers
  })
  const { rerender } = render(
    <HarnessPendingSwitchNotice harnessSwitch={pick(false)} onNotePick={noop} />
  )
  expect(screen.queryByText(/for your next message/)).not.toBeNull()
  rerender(<HarnessPendingSwitchNotice harnessSwitch={pick(true)} onNotePick={noop} />)
  expect(screen.queryByText(/for your next message/)).toBeNull()
  // The pick can still be cancelled while a send steers.
  expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeNull()
})

it("returns a refused model click to the saved pick's checked row", async () => {
  const commits: string[] = []
  render(
    <Harness
      onCommitRows={(rows) => commits.push(rows)}
      picked={{ agent: 'codex', model: 'GPT-6.2-Sol' }}
      accept={false}
    />
  )
  await act(async () => {
    fireEvent.click(screen.getByRole('option', { name: /GPT-6\.1 Terra/ }))
  })
  expect(commitOf(commits.at(-1) ?? '').highlighted).toBe('GPT-6.2-Sol')
})

it("keeps another agent's pick when search picks a model the running agent can't change", async () => {
  const onSwitch = vi.fn()
  render(
    <Harness
      onCommitRows={noop}
      onSwitch={onSwitch}
      picked={{ agent: 'codex', model: 'GPT-6.2-Sol' }}
      liveModel={{ settable: false }}
    />
  )
  const search = screen.getByPlaceholderText('Search all models and agents')
  await act(async () => {
    fireEvent.change(search, { target: { value: 'Opus 5.5' } })
  })
  await act(async () => {
    fireEvent.keyDown(search, { key: 'Enter' })
  })
  expect(onSwitch).not.toHaveBeenCalled()
})

it("keeps the running agent's model action when it has a catalog entry", () => {
  render(<Harness onCommitRows={noop} liveModel={{ action: { type: 'agent-picker' } }} />)
  expect(screen.queryByRole('button', { name: 'Choose in agent picker…' })).not.toBeNull()
})

it('names a non-TUI agent beside the model when it has no icon', () => {
  render(
    <TooltipProvider>
      <Popover>
        <NativeChatSessionOptionPickerTrigger
          agentIcon="custom-agent"
          agentLabel="Custom"
          modelLabel="Model X"
          optionsLabel=""
          accessibleName="Model"
          tooltipLabel="Model X"
          disabled={false}
          disabledReason={null}
          dispatched={false}
          triggerRef={null}
          onKeyDown={noop}
        />
      </Popover>
    </TooltipProvider>
  )
  expect(screen.queryByText('· Custom')).not.toBeNull()
})

it("shows another agent's loading status when the rail opens it before its models are read", async () => {
  const codex: AgentPickerEntry = { ...entry('codex', 'Codex'), catalogRead: 'pending' }
  // A working chat stages the pick, so Codex's pane shows while Claude keeps running.
  render(<Harness onCommitRows={noop} entries={[entry('claude', 'Claude'), codex]} working />)
  expect(screen.queryByText('Loading models…')).toBeNull()
  await act(async () => {
    fireEvent.click(screen.getByRole('tab', { name: /Codex/ }))
  })
  expect(screen.queryByText('Loading models…')).not.toBeNull()
})
