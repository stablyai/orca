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
        declaredDefaultEffort: 'medium',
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
  effortValue: string | undefined,
  modelValueSource: SessionOptionDescriptor['valueSource'] = 'reported',
  effortValueSource: SessionOptionDescriptor['valueSource'] = effortValue ? 'reported' : 'unknown'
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
      ...(effortValue !== undefined ? { currentValue: effortValue } : {}),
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
    'thought_level',
    effortValueSource
  )
]

type DeferredWrite = {
  id: string
  value: unknown
  /** Step 1: setOption RPC resolves (clears pendingIds) while controller overlay stays active (Frame T2). */
  resolveWrite: (t2Snapshot: SessionOptionDescriptor[]) => void
  /** Step 2: subsequent agentSession.options read retires the overlay with authoritative Frame T3 state. */
  retireOptionsRead: (t3Snapshot: SessionOptionDescriptor[]) => void
}

function renderTwoPhaseHarness(initialSnapshot: SessionOptionDescriptor[]) {
  const pendingWrites: DeferredWrite[] = []
  const setOptionCalls: { id: string; value: unknown }[] = []

  function TwoPhaseHarness() {
    const [snapshot, setSnapshot] = useState(() => initialSnapshot)
    const [settling, setSettling] = useState<ReadonlySet<string>>(() => new Set())
    const surface: SessionOptionsSurface = {
      getSnapshot: () => snapshot,
      subscribe: () => () => {},
      isOptionSettling: (id) => settling.has(id),
      setOption: (id, value) => {
        setOptionCalls.push({ id, value })
        setSettling((current) => new Set(current).add(id))
        return new Promise((resolve) => {
          pendingWrites.push({
            id,
            value,
            resolveWrite: (t2Snapshot) => {
              setSnapshot(t2Snapshot)
              resolve({ snapshot: t2Snapshot })
            },
            retireOptionsRead: (t3Snapshot) => {
              setSettling((current) => {
                const next = new Set(current)
                next.delete(id)
                return next
              })
              setSnapshot(t3Snapshot)
            }
          })
        })
      },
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

  render(<TwoPhaseHarness />)
  return { pendingWrites, setOptionCalls }
}

const effortSlider = () => screen.getByRole('slider', { name: 'Effort' })
const isEffortThumbHidden = () =>
  effortSlider()
    .querySelector('[data-effort-thumb]')!
    .parentElement!.className.includes('invisible')

it('waits across two-phase async RPCs without flashing fake Medium or overwriting host effort', async () => {
  const { pendingWrites, setOptionCalls } = renderTwoPhaseHarness(
    buildSnapshot('gemini-4-neon', 'xhigh')
  )
  expect(effortSlider().getAttribute('aria-valuetext')).toBe('Extra high')

  // Switch 1: Neon (xhigh) -> Carbon (high).
  await act(async () => fireEvent.click(screen.getByRole('option', { name: 'Gemini 4 Carbon' })))
  await waitFor(() => expect(pendingWrites).toHaveLength(1))
  const toCarbon = pendingWrites.shift()!
  expect(toCarbon).toMatchObject({ id: 'model', value: 'gemini-4-carbon' })
  // Frame T1: picked model stays current and never adopts Neon's stale xhigh.
  expect(screen.getByRole('option', { name: 'Gemini 4 Carbon' }).getAttribute('data-current')).toBe(
    'true'
  )
  expect(effortSlider().getAttribute('aria-valuetext')).not.toBe('Extra high')

  // Frame T2: RPC 1 resolves (pendingIds cleared), but options read has not retired overlay yet.
  await act(async () =>
    toCarbon.resolveWrite(buildSnapshot('gemini-4-carbon', undefined, 'dispatched', 'unknown'))
  )
  expect(effortSlider().getAttribute('aria-disabled')).toBeNull()
  expect(
    screen.getByRole('option', { name: 'Gemini 4 Neon' }).getAttribute('aria-disabled')
  ).not.toBe('true')
  expect(effortSlider().getAttribute('aria-valuetext')).toBe('Default')
  expect(isEffortThumbHidden()).toBe(true)

  // Frame T3: RPC 2 retires overlay with authoritative Carbon High.
  await act(async () => toCarbon.retireOptionsRead(buildSnapshot('gemini-4-carbon', 'high')))
  expect(effortSlider().getAttribute('aria-valuetext')).toBe('High')

  // Switch 2: Carbon (high) -> Neon (xhigh), where Neon declares defaultEffort: 'medium'.
  await act(async () => fireEvent.click(screen.getByRole('option', { name: 'Gemini 4 Neon' })))
  await waitFor(() => expect(pendingWrites).toHaveLength(1))
  const toNeon = pendingWrites.shift()!
  expect(toNeon).toMatchObject({ id: 'model', value: 'gemini-4-neon' })
  // Frame T1: waiting on Neon must stay unplaced, not flash declaredDefaultEffort Medium.
  expect(effortSlider().getAttribute('aria-valuetext')).not.toBe('Medium')
  expect(effortSlider().getAttribute('aria-valuetext')).not.toBe('High')
  expect(isEffortThumbHidden()).toBe(true)

  // Frame T2: RPC 1 resolves and view projects declaredDefaultEffort 'medium' under overlay.
  await act(async () =>
    toNeon.resolveWrite(buildSnapshot('gemini-4-neon', 'medium', 'dispatched', 'default'))
  )
  // Popover stays interactive (never disabled by settling) and does not show/latch fake Medium.
  expect(effortSlider().getAttribute('aria-disabled')).toBeNull()
  expect(
    screen.getByRole('option', { name: 'Gemini 4 Carbon' }).getAttribute('aria-disabled')
  ).not.toBe('true')
  expect(effortSlider().getAttribute('aria-valuetext')).not.toBe('Medium')
  expect(isEffortThumbHidden()).toBe(true)

  // Frame T3: RPC 2 retires overlay with host's true Neon XHigh.
  await act(async () => toNeon.retireOptionsRead(buildSnapshot('gemini-4-neon', 'xhigh')))
  expect(effortSlider().getAttribute('aria-valuetext')).toBe('Extra high')
  expect(isEffortThumbHidden()).toBe(false)

  // Re-clicking Neon or pressing Enter after settlement must emit 0 effort writes.
  const callsBeforeConfirm = setOptionCalls.length
  await act(async () => fireEvent.click(screen.getByRole('option', { name: 'Gemini 4 Neon' })))
  expect(setOptionCalls.slice(callsBeforeConfirm)).toEqual([])

  const searchInput = document.querySelector<HTMLInputElement>('[cmdk-input]')!
  await act(async () => fireEvent.keyDown(searchInput, { key: 'Enter' }))
  expect(setOptionCalls.filter((call) => call.id === 'effort')).toEqual([])
})

it('applies explicit effort edits immediately even during T2 settling without host overwrite', async () => {
  const { pendingWrites } = renderTwoPhaseHarness(buildSnapshot('gemini-4-carbon', 'high'))
  expect(effortSlider().getAttribute('aria-valuetext')).toBe('High')

  await act(async () => fireEvent.click(screen.getByRole('option', { name: 'Gemini 4 Neon' })))
  await waitFor(() => expect(pendingWrites).toHaveLength(1))
  const toNeon = pendingWrites.shift()!
  await act(async () =>
    toNeon.resolveWrite(buildSnapshot('gemini-4-neon', 'medium', 'dispatched', 'default'))
  )
  expect(effortSlider().getAttribute('aria-disabled')).toBeNull()

  // User adjusts effort during T2 settling: takes effect at once and survives late model read.
  await act(async () => fireEvent.keyDown(effortSlider(), { key: 'ArrowRight' }))
  await waitFor(() => expect(pendingWrites).toHaveLength(1))
  const effortWrite = pendingWrites.shift()!
  expect(effortWrite).toMatchObject({ id: 'effort', value: 'low' })
  expect(effortSlider().getAttribute('aria-valuetext')).toBe('Low')

  await act(async () => toNeon.retireOptionsRead(buildSnapshot('gemini-4-neon', 'xhigh')))
  expect(effortSlider().getAttribute('aria-valuetext')).toBe('Low')

  await act(async () => effortWrite.resolveWrite(buildSnapshot('gemini-4-neon', 'low')))
  await act(async () => effortWrite.retireOptionsRead(buildSnapshot('gemini-4-neon', 'low')))
  expect(effortSlider().getAttribute('aria-valuetext')).toBe('Low')
})

it('preserves and syncs effort on settled dispatched sessions and leaves unknown effort unplaced', async () => {
  const { pendingWrites } = renderTwoPhaseHarness(
    buildSnapshot('gemini-4-neon', 'xhigh', 'dispatched')
  )
  // Settled session with dispatched model keeps its effort on open.
  expect(effortSlider().getAttribute('aria-valuetext')).toBe('Extra high')

  // Switching to Carbon whose settled dispatched snapshot reports High syncs High.
  await act(async () => fireEvent.click(screen.getByRole('option', { name: 'Gemini 4 Carbon' })))
  await waitFor(() => expect(pendingWrites).toHaveLength(1))
  const toCarbon = pendingWrites.shift()!
  await act(async () =>
    toCarbon.resolveWrite(buildSnapshot('gemini-4-carbon', undefined, 'dispatched', 'unknown'))
  )
  await act(async () =>
    toCarbon.retireOptionsRead(buildSnapshot('gemini-4-carbon', 'high', 'dispatched'))
  )
  expect(effortSlider().getAttribute('aria-valuetext')).toBe('High')

  // Switching to Neon then back to resting Carbon with effort: undefined stays unplaced.
  await act(async () => fireEvent.click(screen.getByRole('option', { name: 'Gemini 4 Neon' })))
  await waitFor(() => expect(pendingWrites).toHaveLength(1))
  const toNeon = pendingWrites.shift()!
  await act(async () =>
    toNeon.resolveWrite(buildSnapshot('gemini-4-neon', 'medium', 'dispatched', 'default'))
  )
  await act(async () =>
    toNeon.retireOptionsRead(buildSnapshot('gemini-4-neon', 'xhigh', 'dispatched'))
  )
  expect(effortSlider().getAttribute('aria-valuetext')).toBe('Extra high')

  await act(async () => fireEvent.click(screen.getByRole('option', { name: 'Gemini 4 Carbon' })))
  await waitFor(() => expect(pendingWrites).toHaveLength(1))
  const toRestingCarbon = pendingWrites.shift()!
  await act(async () =>
    toRestingCarbon.resolveWrite(
      buildSnapshot('gemini-4-carbon', undefined, 'dispatched', 'unknown')
    )
  )
  await act(async () =>
    toRestingCarbon.retireOptionsRead(
      buildSnapshot('gemini-4-carbon', undefined, 'dispatched', 'unknown')
    )
  )
  expect(effortSlider().getAttribute('aria-valuetext')).toBe('Default')
  expect(isEffortThumbHidden()).toBe(true)
})
