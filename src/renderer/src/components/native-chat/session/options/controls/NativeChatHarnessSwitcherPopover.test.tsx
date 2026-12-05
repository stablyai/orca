// @vitest-environment happy-dom

import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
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

const MODELS = { claude: ['Opus 5.5', 'Sonnet 5.5'], codex: ['GPT-6.2-Sol', 'GPT-6.1 Terra'] }

function entry(agent: 'claude' | 'codex', label: string): AgentPickerEntry {
  return {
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
      models: MODELS[agent].map((id) => ({ id, label: id, isDefault: false, efforts: [] }))
    },
    catalogRead: 'settled'
  }
}

const ENTRIES = [entry('claude', 'Claude'), entry('codex', 'Codex')]
const LIVE: SessionOptionDescriptor[] = [
  {
    id: 'model',
    category: 'model',
    label: 'Model',
    transport: 'agent-session',
    settable: true,
    valueSource: 'reported',
    kind: {
      type: 'select',
      currentValue: 'Sonnet 5.5',
      choices: MODELS.claude.map((value) => ({ value, label: value }))
    }
  }
]

function Harness({
  onSwitch,
  onSet,
  entries = ENTRIES,
  accept = true,
  hold = false,
  cliUpdate
}: {
  onSwitch: (agent: string, options?: Readonly<Record<string, string>>) => void
  onSet: (id: string, value: unknown) => void
  entries?: AgentPickerEntry[]
  /** False: the composer draft refuses every pick. */
  accept?: boolean
  /** True: live writes never settle. */
  hold?: boolean
  cliUpdate?: SessionOptionsSurface['cliUpdate']
}) {
  const [pick, setPick] = useState<NativeChatHarnessSwitchControl['pendingSwitch']>(null)
  const surface: SessionOptionsSurface = {
    ...(cliUpdate ? { cliUpdate } : {}),
    getSnapshot: () => LIVE,
    subscribe: () => () => {},
    setOption: async (id, value) => {
      onSet(id, value)
      await (hold ? new Promise(() => {}) : undefined)
      return { ok: true, snapshot: LIVE }
    },
    invokeAction: async () => ({ ok: true, snapshot: LIVE })
  }
  const harnessSwitch: NativeChatHarnessSwitchControl = {
    activeAgent: 'claude',
    selectedAgent: pick?.agent ?? 'claude',
    pendingSwitch: pick,
    pickedTargetSelection: pick ? { agent: pick.agent } : undefined,
    switching: false,
    entries,
    switchTo: async (agent, options) => {
      onSwitch(agent, options)
      if (!accept) {
        return false
      }
      setPick(agent === 'claude' ? null : { agent })
      return true
    }
  }
  return (
    <TooltipProvider>
      <NativeChatSessionOptionPickers
        surface={surface}
        snapshot={LIVE}
        isWorking={false}
        harnessSwitch={harnessSwitch}
        defaultOpen
      />
    </TooltipProvider>
  )
}

const search = () => document.querySelector<HTMLInputElement>('[cmdk-input]')!

it('picks another agent from the rail with no options, so its defaults apply', async () => {
  const onSwitch = vi.fn()
  render(<Harness onSwitch={onSwitch} onSet={vi.fn()} />)
  await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Codex' })))
  expect(onSwitch).toHaveBeenCalledWith('codex', undefined)
  expect(screen.getByRole('status').textContent).toContain('Codex')
})

it('closes on Enter after picking a searched model of another agent, launching nothing', async () => {
  const onSwitch = vi.fn()
  const onSet = vi.fn()
  render(<Harness onSwitch={onSwitch} onSet={onSet} />)
  await act(async () => fireEvent.change(search(), { target: { value: 'GPT-6.1 Terra' } }))
  await act(async () => fireEvent.keyDown(search(), { key: 'Enter' }))
  expect(onSwitch.mock.calls).toEqual([['codex', { model: 'GPT-6.1 Terra' }]])
  expect(onSet).not.toHaveBeenCalled()
  expect(document.querySelector('[data-agent-launch-picker]')).toBeNull()
})

it('applies a running-agent model pick now and drops a pick of another agent', async () => {
  const onSwitch = vi.fn()
  const onSet = vi.fn()
  render(<Harness onSwitch={onSwitch} onSet={onSet} />)
  await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Codex' })))
  await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Claude' })))
  await act(async () => fireEvent.click(screen.getByRole('option', { name: /Opus 5\.5/ })))
  expect(onSet).toHaveBeenCalledWith('model', 'Opus 5.5')
  expect(onSwitch).toHaveBeenLastCalledWith('claude', undefined)
  expect(screen.queryByRole('status')).toBeNull()
})

it('cancels a pick of another agent from the footer', async () => {
  const onSwitch = vi.fn()
  render(<Harness onSwitch={onSwitch} onSet={vi.fn()} />)
  await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Codex' })))
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' })))
  expect(onSwitch).toHaveBeenLastCalledWith('claude', undefined)
  expect(screen.queryByRole('status')).toBeNull()
})

it('keeps main’s model picker while switching is not released', () => {
  release.on = false
  const onSwitch = vi.fn()
  render(<Harness onSwitch={onSwitch} onSet={vi.fn()} />)
  expect(document.querySelector('[data-agent-launch-picker]')).toBeNull()
  expect(screen.queryByRole('tab')).toBeNull()
  expect(screen.getByRole('option', { name: /Sonnet 5\.5/ })).toBeTruthy()
  expect(onSwitch).not.toHaveBeenCalled()
})

it('stays open when the composer refuses the pick', async () => {
  render(<Harness onSwitch={vi.fn()} onSet={vi.fn()} accept={false} />)
  await act(async () => fireEvent.change(search(), { target: { value: 'GPT-6.1 Terra' } }))
  await act(async () => fireEvent.keyDown(search(), { key: 'Enter' }))
  expect(document.querySelector('[data-agent-launch-picker]')).not.toBeNull()
})

it('holds further picks while a live write is in flight', async () => {
  const onSet = vi.fn()
  const onSwitch = vi.fn()
  render(<Harness onSwitch={onSwitch} onSet={onSet} hold />)
  await act(async () => fireEvent.click(screen.getByRole('option', { name: /Opus 5\.5/ })))
  await act(async () => fireEvent.click(screen.getByRole('option', { name: /Sonnet 5\.5/ })))
  expect(onSet.mock.calls).toEqual([['model', 'Opus 5.5']])
  expect(screen.getByRole('option', { name: /Sonnet 5\.5/ }).getAttribute('aria-disabled')).toBe(
    'true'
  )
  // The rail holds too: Codex is not picked while the write is out.
  await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Codex' })))
  expect(onSwitch.mock.calls.filter(([agent]) => agent === 'codex')).toEqual([])
})

it('keeps the running agent’s CLI update for a model its CLI is too old for', () => {
  const start = vi.fn()
  render(
    <Harness
      onSwitch={vi.fn()}
      onSet={vi.fn()}
      cliUpdate={{
        agent: 'claude',
        models: [{ id: 'Opus 6', name: 'Opus 6', minVersion: '9.0.0' }],
        runnable: true,
        phase: 'idle',
        start,
        openFailure: () => {}
      }}
    />
  )
  fireEvent.click(screen.getByRole('button', { name: 'Update' }))
  expect(start).toHaveBeenCalled()
})

it('shows whole model rows at rest, searching, with a pick pending, and both', async () => {
  const listPx = () => {
    const row = document.querySelector<HTMLElement>('[data-agent-launch-setup]')?.parentElement
      ?.parentElement
    const px = Number(/calc\((\d+)px/.exec(row?.style.height ?? '')?.[1])
    // 4px of group padding, then whole 32px model rows.
    return (px - 4) % 32 === 0 && px > 4 ? 'whole' : `cut ${row?.style.height}`
  }
  render(<Harness onSwitch={vi.fn()} onSet={vi.fn()} />)
  const states = [listPx()]
  await act(async () => fireEvent.change(search(), { target: { value: 'GPT' } }))
  states.push(listPx())
  await act(async () => fireEvent.change(search(), { target: { value: '' } }))
  await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Codex' })))
  expect(screen.getByRole('status')).toBeTruthy()
  states.push(listPx())
  await act(async () => fireEvent.change(search(), { target: { value: 'GPT' } }))
  states.push(listPx())
  expect(states).toEqual(['whole', 'whole', 'whole', 'whole'])
})

it('applies nothing live when the composer refuses a running-agent pick', async () => {
  const onSet = vi.fn()
  render(<Harness onSwitch={vi.fn()} onSet={onSet} accept={false} />)
  await act(async () => fireEvent.click(screen.getByRole('option', { name: /Opus 5\.5/ })))
  expect(onSet).not.toHaveBeenCalled()
})
