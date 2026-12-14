// @vitest-environment happy-dom

import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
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
  label: string,
  kind: SessionOptionDescriptor['kind'],
  category?: SessionOptionDescriptor['category'],
  valueSource: SessionOptionDescriptor['valueSource'] = 'reported'
): SessionOptionDescriptor => ({
  id,
  category,
  label,
  transport: 'agent-session',
  settable: true,
  valueSource,
  kind
})

const AGY_ENTRY: AgentPickerEntry = {
  agent: 'antigravity',
  label: 'Antigravity',
  rows: [{ kind: 'chat', agent: 'antigravity' }],
  surfaces: ['chat'],
  defaultSurface: 'chat',
  terminal: {},
  structured: {},
  coherentCatalog: true,
  catalog: {
    origin: 'probe',
    fetchedAt: 1,
    listingNamesConfiguredModel: true,
    models: [
      {
        id: 'gemini-4-neon',
        label: 'Gemini 4 Neon',
        isDefault: true,
        defaultEffort: 'medium',
        efforts: [
          { value: 'low', label: 'Low' },
          { value: 'medium', label: 'Medium' },
          { value: 'high', label: 'High' },
          { value: 'xhigh', label: 'Extra high' }
        ]
      },
      {
        id: 'gemini-4-carbon',
        label: 'Gemini 4 Carbon',
        isDefault: false,
        efforts: [
          { value: 'low', label: 'Low' },
          { value: 'medium', label: 'Medium' },
          { value: 'high', label: 'High' }
        ]
      }
    ]
  },
  catalogRead: 'settled'
}

const buildSnapshot = (
  modelValue: string,
  effortValue: string,
  modelValueSource: SessionOptionDescriptor['valueSource'] = 'reported'
): SessionOptionDescriptor[] => [
  opt(
    'model',
    'Model',
    {
      type: 'select',
      currentValue: modelValue,
      choices: [
        { value: 'gemini-4-neon', label: 'Gemini 4 Neon' },
        { value: 'gemini-4-carbon', label: 'Gemini 4 Carbon' }
      ]
    },
    'model',
    modelValueSource
  ),
  opt(
    'effort',
    'Effort',
    {
      type: 'select',
      currentValue: effortValue,
      choices:
        modelValue === 'gemini-4-carbon'
          ? [
              { value: 'low', label: 'Low' },
              { value: 'medium', label: 'Medium' },
              { value: 'high', label: 'High' }
            ]
          : [
              { value: 'low', label: 'Low' },
              { value: 'medium', label: 'Medium' },
              { value: 'high', label: 'High' },
              { value: 'xhigh', label: 'Extra high' }
            ]
    },
    'thought_level'
  )
]

it('syncs host-reported effort after open model switches without losing in-flight or explicit effort', async () => {
  const pendingWrites: {
    id: string
    value: unknown
    resolve: (next: SessionOptionDescriptor[]) => void
  }[] = []
  function LiveHarness() {
    const [snapshot, setSnapshot] = useState(() => buildSnapshot('gemini-4-neon', 'xhigh'))
    const surface: SessionOptionsSurface = {
      getSnapshot: () => snapshot,
      subscribe: () => () => {},
      setOption: (id, value) =>
        new Promise((resolve) => {
          pendingWrites.push({
            id,
            value,
            resolve: (next) => {
              setSnapshot(next)
              resolve({ snapshot: next })
            }
          })
        }),
      invokeAction: async () => ({ snapshot })
    }
    const harnessSwitch: NativeChatHarnessSwitchControl = {
      activeAgent: 'antigravity',
      selectedAgent: 'antigravity',
      pendingSwitch: null,
      switching: false,
      entries: [AGY_ENTRY],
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

  render(<LiveHarness />)
  expect(screen.getByRole('slider', { name: 'Effort' }).getAttribute('aria-valuetext')).toBe(
    'Extra high'
  )

  // Switch Neon (xhigh) -> Carbon while keeping the popover open.
  await act(async () => fireEvent.click(screen.getByRole('option', { name: 'Gemini 4 Carbon' })))
  await waitFor(() => expect(pendingWrites).toHaveLength(1))
  expect(pendingWrites[0]).toMatchObject({ id: 'model', value: 'gemini-4-carbon' })
  // While in-flight, the picked model stays current and does not adopt Neon's stale xhigh.
  expect(screen.getByRole('option', { name: 'Gemini 4 Carbon' }).getAttribute('data-current')).toBe(
    'true'
  )
  expect(screen.getByRole('slider', { name: 'Effort' }).getAttribute('aria-valuetext')).not.toBe(
    'Extra high'
  )

  // Host settles on Carbon with High effort -> slider must sync to High (not stay unplaced).
  await act(async () => pendingWrites.shift()!.resolve(buildSnapshot('gemini-4-carbon', 'high')))
  expect(screen.getByRole('slider', { name: 'Effort' }).getAttribute('aria-valuetext')).toBe('High')

  // Switch Carbon (high) -> Neon while keeping the popover open.
  await act(async () => fireEvent.click(screen.getByRole('option', { name: 'Gemini 4 Neon' })))
  await waitFor(() => expect(pendingWrites).toHaveLength(1))
  expect(pendingWrites[0]).toMatchObject({ id: 'model', value: 'gemini-4-neon' })

  // Host restores Neon's XHigh effort -> slider must sync to Extra high (not fall back to Medium).
  await act(async () => pendingWrites.shift()!.resolve(buildSnapshot('gemini-4-neon', 'xhigh')))
  expect(screen.getByRole('slider', { name: 'Effort' }).getAttribute('aria-valuetext')).toBe(
    'Extra high'
  )

  // Explicit effort edit stays at the user's choice while in-flight and after host confirmation.
  await act(async () =>
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Effort' }), { key: 'ArrowLeft' })
  )
  await waitFor(() => expect(pendingWrites).toHaveLength(1))
  expect(pendingWrites[0]).toMatchObject({ id: 'effort', value: 'high' })
  expect(screen.getByRole('slider', { name: 'Effort' }).getAttribute('aria-valuetext')).toBe('High')
  await act(async () => pendingWrites.shift()!.resolve(buildSnapshot('gemini-4-neon', 'high')))
  expect(screen.getByRole('slider', { name: 'Effort' }).getAttribute('aria-valuetext')).toBe('High')
})

it('preserves and syncs effort on settled sessions whose model valueSource is dispatched', async () => {
  const pendingWrites: {
    id: string
    value: unknown
    resolve: (next: SessionOptionDescriptor[]) => void
  }[] = []
  function DispatchedHarness() {
    const [snapshot, setSnapshot] = useState(() =>
      buildSnapshot('gemini-4-neon', 'xhigh', 'dispatched')
    )
    const surface: SessionOptionsSurface = {
      getSnapshot: () => snapshot,
      subscribe: () => () => {},
      setOption: (id, value) =>
        new Promise((resolve) => {
          pendingWrites.push({
            id,
            value,
            resolve: (next) => {
              setSnapshot(next)
              resolve({ snapshot: next })
            }
          })
        }),
      invokeAction: async () => ({ snapshot })
    }
    const harnessSwitch: NativeChatHarnessSwitchControl = {
      activeAgent: 'antigravity',
      selectedAgent: 'antigravity',
      pendingSwitch: null,
      switching: false,
      entries: [AGY_ENTRY],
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

  render(<DispatchedHarness />)
  // Opening a resting/unstarted session with a settled dispatched model must keep its effort.
  expect(screen.getByRole('slider', { name: 'Effort' }).getAttribute('aria-valuetext')).toBe(
    'Extra high'
  )

  await act(async () => fireEvent.click(screen.getByRole('option', { name: 'Gemini 4 Carbon' })))
  await waitFor(() => expect(pendingWrites).toHaveLength(1))
  await act(async () =>
    pendingWrites.shift()!.resolve(buildSnapshot('gemini-4-carbon', 'high', 'dispatched'))
  )
  // Settling on Carbon with model valueSource still 'dispatched' must sync High effort.
  expect(screen.getByRole('slider', { name: 'Effort' }).getAttribute('aria-valuetext')).toBe('High')
})
