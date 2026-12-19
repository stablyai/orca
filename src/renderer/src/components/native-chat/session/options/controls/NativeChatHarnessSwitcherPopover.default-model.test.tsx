// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { AgentSessionModelOption } from '../../../../../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import type {
  SessionOptionDescriptor,
  SessionOptionsSurface
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { NativeChatSessionOptionPickers } from './NativeChatSessionOptionPickers'
import { TooltipProvider } from '../../../../ui/tooltip'
import type { NativeChatHarnessSwitchControl } from '../structured/use-native-chat-harness-switch'

const release = vi.hoisted(() => ({ on: true }))
vi.mock(
  '../../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => release.on })
)

afterEach(() => {
  cleanup()
  release.on = true
})

const opt = (
  id: string,
  label: string,
  kind: SessionOptionDescriptor['kind'],
  category?: SessionOptionDescriptor['category']
): SessionOptionDescriptor => ({
  id,
  category,
  label,
  transport: 'agent-session',
  settable: true,
  valueSource: 'reported',
  kind
})

const entry = (
  agent: 'claude' | 'codex',
  label: string,
  models: AgentSessionModelOption[]
): AgentPickerEntry => ({
  agent,
  label,
  rows: [],
  surfaces: ['chat'],
  defaultSurface: 'chat',
  terminal: {},
  structured: {},
  catalog: { origin: 'probe', fetchedAt: 1, models },
  catalogRead: 'settled'
})

const DEFAULT_MODEL = opt(
  'model',
  'Model',
  {
    type: 'select',
    currentValue: 'Sonnet 5.5',
    choices: ['Opus 5.5', 'Sonnet 5.5'].map((value) => ({ value, label: value }))
  },
  'model'
)

const ENTRIES: AgentPickerEntry[] = [
  entry('claude', 'Claude', [
    { id: 'Opus 5.5', label: 'Opus 5.5', isDefault: false, efforts: [] },
    {
      id: 'Sonnet 5.5',
      label: 'Sonnet 5.5',
      isDefault: true,
      efforts: [
        { value: 'medium', label: 'Medium' },
        { value: 'xhigh', label: 'Extra high' }
      ],
      serviceTiers: [
        { value: 'default', label: 'Standard' },
        { value: 'fast', label: 'Fast' },
        { value: 'flex', label: 'Flex' }
      ]
    }
  ]),
  entry('codex', 'Codex', [
    { id: 'GPT-6.2-Sol', label: 'GPT-6.2-Sol', isDefault: false, efforts: [] }
  ])
]

function Harness({
  snapshot,
  onSet
}: {
  snapshot: SessionOptionDescriptor[]
  onSet: (id: string, value: unknown) => void
}) {
  const surface: SessionOptionsSurface = {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    setOption: async (id, value) => (onSet(id, value), { ok: true, snapshot }),
    invokeAction: async () => ({ ok: true, snapshot })
  }
  const harnessSwitch: NativeChatHarnessSwitchControl = {
    activeAgent: 'claude',
    selectedAgent: 'claude',
    pendingSwitch: null,
    switching: false,
    entries: ENTRIES,
    switchTo: async () => true
  }
  return (
    <TooltipProvider>
      <NativeChatSessionOptionPickers
        surface={surface}
        snapshot={snapshot}
        isWorking={false}
        harnessSwitch={harnessSwitch}
        defaultOpen
      />
    </TooltipProvider>
  )
}

const search = () => screen.getByRole('combobox')

const DEFAULT_SNAPSHOT: SessionOptionDescriptor[] = [
  { ...DEFAULT_MODEL, valueSource: 'default' },
  {
    ...opt(
      'effort',
      'Effort',
      {
        type: 'select',
        currentValue: 'medium',
        choices: [
          { value: 'medium', label: 'Medium' },
          { value: 'xhigh', label: 'Extra high' }
        ]
      },
      'thought_level'
    ),
    valueSource: 'default'
  },
  opt(
    'serviceTier',
    'Speed',
    {
      type: 'select',
      currentValue: 'default',
      choices: [
        { value: 'default', label: 'Standard' },
        { value: 'fast', label: 'Fast' },
        { value: 'flex', label: 'Flex' }
      ]
    },
    'mode'
  )
]

const VALUE_SOURCES = [
  { valueSource: 'default', writes: true },
  { valueSource: 'unknown', writes: true },
  { valueSource: 'reported', writes: false },
  { valueSource: 'applied', writes: false }
] as const

it.each(
  [true, false].flatMap((switcherOn) => VALUE_SOURCES.map((source) => ({ ...source, switcherOn })))
)(
  're-selecting the $valueSource current model writes it: $writes (switcher released: $switcherOn)',
  async ({ valueSource, writes, switcherOn }) => {
    release.on = switcherOn
    const onSet = vi.fn()
    render(<Harness snapshot={[{ ...DEFAULT_MODEL, valueSource }]} onSet={onSet} />)
    await act(async () => fireEvent.click(screen.getByRole('option', { name: 'Sonnet 5.5' })))
    expect(onSet.mock.calls).toEqual(writes ? [['model', 'Sonnet 5.5']] : [])
  }
)

it('writes a defaulted model before the effort a combined search pick changes', async () => {
  const onSet = vi.fn()
  render(<Harness snapshot={DEFAULT_SNAPSHOT} onSet={onSet} />)
  await act(async () => fireEvent.change(search(), { target: { value: 'Sonnet 5.5 Extra high' } }))
  await act(async () => fireEvent.keyDown(search(), { key: 'Enter' }))
  expect(onSet.mock.calls).toEqual([
    ['model', 'Sonnet 5.5'],
    ['effort', 'xhigh']
  ])
})

it('writes a defaulted model on Enter over its highlighted row', async () => {
  const onSet = vi.fn()
  render(<Harness snapshot={DEFAULT_SNAPSHOT} onSet={onSet} />)
  await act(async () => fireEvent.keyDown(search(), { key: 'Enter' }))
  expect(onSet.mock.calls).toEqual([['model', 'Sonnet 5.5']])
})

it('does not pin a defaulted model when the current speed is re-selected', async () => {
  const onSet = vi.fn()
  render(<Harness snapshot={DEFAULT_SNAPSHOT} onSet={onSet} />)
  const speedButton = screen.getByRole('button', { name: /Speed|Standard/i })
  await act(async () => fireEvent.pointerDown(speedButton))
  await act(async () => fireEvent.click(speedButton))
  const standardItem = await screen.findByRole('menuitemradio', { name: 'Standard' })
  await act(async () => fireEvent.click(standardItem))
  expect(onSet).not.toHaveBeenCalled()
})

it.each([
  { valueSource: 'default', method: 'click', writes: true },
  { valueSource: 'default', method: 'enter', writes: true },
  { valueSource: 'unknown', method: 'click', writes: true },
  { valueSource: 'reported', method: 'click', writes: false }
] as const)(
  'a search pick by $method of the $valueSource model from another agent pane writes it: $writes',
  async ({ valueSource, method, writes }) => {
    const onSet = vi.fn()
    render(<Harness snapshot={[{ ...DEFAULT_MODEL, valueSource }]} onSet={onSet} />)
    await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Codex' })))
    await act(async () => fireEvent.change(search(), { target: { value: 'Sonnet 5.5' } }))
    await act(async () =>
      method === 'click'
        ? fireEvent.click(screen.getByRole('option', { name: /Sonnet 5\.5/ }))
        : fireEvent.keyDown(search(), { key: 'Enter' })
    )
    expect(onSet.mock.calls).toEqual(writes ? [['model', 'Sonnet 5.5']] : [])
  }
)
