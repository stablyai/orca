// @vitest-environment happy-dom

import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import type {
  SessionOptionDescriptor,
  SessionOptionsSurface
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { NativeChatSessionOptionPickers } from './NativeChatSessionOptionPickers'
import { TooltipProvider } from '../../../../ui/tooltip'
import type { NativeChatHarnessSwitchControl } from '../structured/use-native-chat-harness-switch'

vi.mock(
  '../../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => true })
)

afterEach(cleanup)

const opt = (
  id: string,
  kind: SessionOptionDescriptor['kind'],
  category?: SessionOptionDescriptor['category']
): SessionOptionDescriptor => ({
  id,
  category,
  label: id,
  transport: 'agent-session',
  settable: true,
  valueSource: 'reported',
  kind
})

const efforts = ['low', 'medium', 'high', 'xhigh'].map((value) => ({ value, label: value }))
const liveOptions = (effort: string): SessionOptionDescriptor[] => [
  opt(
    'model',
    {
      type: 'select',
      currentValue: 'Sonnet 5.5',
      choices: ['Sonnet 5.5', 'Opus 5.5'].map((value) => ({ value, label: value }))
    },
    'model'
  ),
  opt(
    'effort',
    {
      type: 'select',
      currentValue: effort,
      choices: efforts
    },
    'thought_level'
  ),
  opt('fastMode', { type: 'boolean', currentValue: false })
]

/** A running Claude chat whose option writes stay in flight until the test settles them. */
function LiveWriteHarness({
  writes,
  onSet,
  catalog,
  initialEffort = 'low',
  switchedEffort = 'medium'
}: {
  catalog?: AgentPickerEntry['catalog']
  initialEffort?: string
  switchedEffort?: string
  writes: (() => void)[]
  onSet: (id: string, value: unknown) => void
}) {
  const [snapshot, setSnapshot] = useState(() => liveOptions(initialEffort))
  // The session reports each write's value once it settles, as a live agent does.
  const settle = (id: string, value: unknown) =>
    setSnapshot((current) =>
      current.map((row) =>
        row.id !== id
          ? row
          : row.kind.type === 'boolean'
            ? { ...row, kind: { ...row.kind, currentValue: value === true } }
            : { ...row, kind: { ...row.kind, currentValue: String(value) } }
      )
    )
  const surface: SessionOptionsSurface = {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    setOption: async (id, value) => {
      onSet(id, value)
      await new Promise<void>((resolve) =>
        writes.push(() => {
          settle(id, value)
          if (id === 'model') {
            settle('effort', switchedEffort)
          }
          resolve()
        })
      )
      return { ok: true, snapshot }
    },
    invokeAction: async () => ({ ok: true, snapshot })
  }
  const harnessSwitch: NativeChatHarnessSwitchControl = {
    activeAgent: 'claude',
    selectedAgent: 'claude',
    pendingSwitch: null,
    switching: false,
    entries: [
      {
        agent: 'claude',
        label: 'Claude',
        rows: [],
        surfaces: ['chat'],
        defaultSurface: 'chat',
        terminal: {},
        structured: {},
        catalog: catalog ?? { origin: 'unknown' },
        catalogRead: 'settled'
      }
    ],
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

it('keeps the effort slider focused and enabled through each applied step up to XHigh', async () => {
  const writes: (() => void)[] = []
  const onSet = vi.fn()
  render(<LiveWriteHarness writes={writes} onSet={onSet} />)
  const slider = screen.getByRole('slider', { name: 'Effort' })
  act(() => slider.focus())
  for (const level of ['medium', 'high', 'xhigh']) {
    await act(async () => fireEvent.keyDown(slider, { key: 'ArrowRight' }))
    expect(onSet).toHaveBeenLastCalledWith('effort', level)
    // While the write is in flight the slider stays a focusable, enabled control.
    expect(document.activeElement).toBe(slider)
    expect(slider.getAttribute('tabindex')).toBe('0')
    expect(slider.getAttribute('aria-disabled')).toBeNull()
    await act(async () => writes.shift()?.())
    expect(document.activeElement).toBe(slider)
  }
  expect(onSet).toHaveBeenCalledTimes(3)
  expect(slider.getAttribute('aria-valuetext')).toBe('Extra high')
})

it('keeps the Fast toggle focused during its write and rejects writes until it settles', async () => {
  const writes: (() => void)[] = []
  const onSet = vi.fn()
  const user = userEvent.setup({ delay: null })
  render(<LiveWriteHarness writes={writes} onSet={onSet} />)
  const fast = screen
    .getAllByRole('button', { name: 'Fast' })
    .find((button) => !button.hasAttribute('disabled'))!
  act(() => fast.focus())
  await user.keyboard(' ')
  expect(onSet).toHaveBeenLastCalledWith('fastMode', true)
  expect(document.activeElement).toBe(fast)
  expect(fast.hasAttribute('disabled')).toBe(false)
  expect(fast.getAttribute('aria-pressed')).toBe('true')
  // A second press and a slider step while the write is in flight are both held.
  await user.keyboard(' ')
  await act(async () =>
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Effort' }), { key: 'ArrowRight' })
  )
  expect(onSet).toHaveBeenCalledTimes(1)
  expect(fast.getAttribute('aria-pressed')).toBe('true')
  expect(document.activeElement).toBe(fast)
  await act(async () => writes.shift()?.())
  await user.keyboard(' ')
  expect(onSet.mock.calls).toEqual([
    ['fastMode', true],
    ['fastMode', false]
  ])
})

it('holds a model pick during an effort write and still writes the next effort step', async () => {
  const writes: (() => void)[] = []
  const onSet = vi.fn()
  const user = userEvent.setup({ delay: null })
  render(<LiveWriteHarness writes={writes} onSet={onSet} />)
  const slider = screen.getByRole('slider', { name: 'Effort' })
  act(() => slider.focus())
  await act(async () => fireEvent.keyDown(slider, { key: 'ArrowRight' }))
  const opus = screen.getByRole('option', { name: 'Opus 5.5' })
  expect(opus.getAttribute('aria-disabled')).toBe('true')
  await user.click(opus)
  expect(screen.getByRole('option', { name: 'Sonnet 5.5' }).getAttribute('aria-current')).toBe(
    'true'
  )
  expect(opus.getAttribute('aria-current')).toBeNull()
  await act(async () => writes.shift()?.())
  expect(opus.getAttribute('aria-disabled')).toBe('false')
  act(() => slider.focus())
  await act(async () => fireEvent.keyDown(slider, { key: 'ArrowRight' }))
  expect(onSet.mock.calls).toEqual([
    ['effort', 'medium'],
    ['effort', 'high']
  ])
})

it('uses the effort reported after a model switch for the next step in the open picker', async () => {
  const writes: (() => void)[] = []
  const onSet = vi.fn()
  render(<LiveWriteHarness writes={writes} onSet={onSet} />)
  await act(async () => fireEvent.click(screen.getByRole('option', { name: 'Opus 5.5' })))
  await act(async () => writes.shift()?.())
  const slider = screen.getByRole('slider', { name: 'Effort' })
  expect(slider.getAttribute('aria-valuetext')).toBe('Medium')
  await act(async () => fireEvent.keyDown(slider, { key: 'ArrowRight' }))
  expect(onSet).toHaveBeenLastCalledWith('effort', 'high')
})

it('keeps High while switching to a model that supports High but defaults to Low', async () => {
  const writes: (() => void)[] = []
  const models = ['Sonnet 5.5', 'Opus 5.5'].map((id) => ({
    id,
    label: id,
    isDefault: id === 'Sonnet 5.5',
    efforts,
    defaultEffort: 'low',
    declaredDefaultEffort: 'low'
  }))
  render(
    <LiveWriteHarness
      writes={writes}
      onSet={vi.fn()}
      catalog={{ origin: 'probe', fetchedAt: 1, models }}
      initialEffort="high"
      switchedEffort="high"
    />
  )
  const effort = () => screen.getByRole('slider', { name: 'Effort' }).getAttribute('aria-valuetext')
  expect(effort()).toBe('High')
  await act(async () => fireEvent.click(screen.getByRole('option', { name: 'Opus 5.5' })))
  expect(writes).toHaveLength(1)
  expect(effort()).toBe('High')
  await act(async () => writes.shift()?.())
  expect(effort()).toBe('High')
})
