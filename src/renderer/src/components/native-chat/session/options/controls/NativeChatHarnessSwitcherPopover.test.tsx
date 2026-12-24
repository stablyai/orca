// @vitest-environment happy-dom

import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import type {
  SessionOptionDescriptor,
  SessionOptionsSurface
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import type { PublicKnownRuntimeEnvironment } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeEnvironmentStatus } from '../../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { useAppStore } from '@/store'
import { appRuntimeStatusSubscriptions } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { NativeChatSessionOptionPickers } from './NativeChatSessionOptionPickers'
import { resetClientAppVersionForTests } from './NativeChatHarnessSwitcherPopover'
import { TooltipProvider } from '../../../../ui/tooltip'
import type { NewTabAgentMenuRow } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import type {
  NativeChatHarnessSwitchControl,
  NativeChatHarnessSwitchUnavailable
} from '../structured/use-native-chat-harness-switch'

const release = vi.hoisted(() => ({ on: true }))
vi.mock(
  '../../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => release.on })
)

const observedRows = vi.hoisted((): { rows: NewTabAgentMenuRow[] } => ({ rows: [] }))
const inventoryAgentsSeen = vi.hoisted((): { agents: string[] } => ({ agents: [] }))
const { retryAgentPickerCatalog, forgetHostModelCatalogSnapshots } = vi.hoisted(() => ({
  retryAgentPickerCatalog: vi.fn(),
  forgetHostModelCatalogSnapshots: vi.fn()
}))
vi.mock('@/lib/agent-session/launch/inventory/useAgentDetectionTarget', () => ({
  useAgentDetectionTargetForWorktree: () => undefined
}))
vi.mock('../../../../agent/agent-launch-picker-acquisition', () => ({
  retryAgentPickerCatalog
}))
vi.mock('@/runtime/native-chat/model-catalogs/host-model-catalog-snapshots', () => ({
  forgetHostModelCatalogSnapshots
}))
vi.mock('../../../../agent/launch-menu/use-new-tab-agent-menu-rows', () => ({
  useAgentMenuObservation: () => ({
    model: { state: 'settled' as const, rows: observedRows.rows }
  })
}))
vi.mock('../../../../agent/use-agent-launch-picker-inventory', () => ({
  useAgentLaunchPickerInventory: (_worktreeId: unknown, model: { rows?: NewTabAgentMenuRow[] }) => {
    const rows = model.rows ?? []
    inventoryAgentsSeen.agents = rows.map((row) => row.agent)
    return rows.map((row) => ({
      agent: row.agent,
      label: row.agent === 'claude' ? 'Claude' : 'Codex',
      rows: [row],
      surfaces: ['chat' as const],
      defaultSurface: 'chat' as const,
      terminal: {},
      structured: {},
      catalog: {
        origin: 'probe' as const,
        fetchedAt: 1,
        models: (row.agent === 'claude' ? ['Opus 5.5', 'Sonnet 5.5'] : ['GPT-6.2-Sol']).map(
          (id) => ({ id, label: id, isDefault: false, efforts: [] })
        )
      },
      catalogRead: 'settled' as const
    }))
  }
}))

afterEach(() => {
  cleanup()
  release.on = true
  observedRows.rows = []
  inventoryAgentsSeen.agents = []
  retryAgentPickerCatalog.mockReset()
  forgetHostModelCatalogSnapshots.mockReset()
  resetClientAppVersionForTests()
  useAppStore.setState({
    runtimeEnvironments: [],
    runtimeStatusByEnvironmentId: new Map(),
    agentCliUpdates: new Map()
  })
  vi.restoreAllMocks()
})

const MODELS = { claude: ['Opus 5.5', 'Sonnet 5.5'], codex: ['GPT-6.2-Sol', 'GPT-6.1 Terra'] }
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
    models: MODELS[agent].map((id) => ({ id, label: id, isDefault: false, efforts: [] }))
  },
  catalogRead: 'settled',
  ...extra
})

const ENTRIES = [entry('claude', 'Claude'), entry('codex', 'Codex')]
const LIVE: SessionOptionDescriptor[] = [
  opt(
    'model',
    'Model',
    {
      type: 'select',
      currentValue: 'Sonnet 5.5',
      choices: MODELS.claude.map((value) => ({ value, label: value }))
    },
    'model'
  )
]
const EFFORT_FAST: SessionOptionDescriptor[] = [
  opt(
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
  opt('fastMode', 'Fast mode', { type: 'boolean', currentValue: true })
]

function Harness({
  onSwitch = vi.fn(),
  onSwitchWithLabel,
  onSet = vi.fn(),
  entries = ENTRIES,
  snapshot = LIVE,
  initialPick = null,
  unavailable,
  target,
  defaultOpen = true,
  refuseSwitch = false,
  demandModelCatalog,
  checkCliUpdate
}: {
  onSwitch?: (agent: string, options?: Readonly<Record<string, string>>) => void
  onSwitchWithLabel?: (
    agent: string,
    options?: Readonly<Record<string, string>>,
    modelLabel?: string
  ) => void
  onSet?: (id: string, value: unknown) => void
  entries?: AgentPickerEntry[] | null
  snapshot?: SessionOptionDescriptor[]
  initialPick?: NativeChatHarnessSwitchControl['pendingSwitch']
  unavailable?: NativeChatHarnessSwitchUnavailable
  target?: NativeChatHarnessSwitchControl['target']
  defaultOpen?: boolean
  refuseSwitch?: boolean
  demandModelCatalog?: () => void
  checkCliUpdate?: () => void
}) {
  const [pick, setPick] = useState(initialPick)
  const [targetModelLabel, setTargetModelLabel] = useState<string | undefined>(undefined)
  const surface: SessionOptionsSurface = {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    ...(demandModelCatalog ? { demandModelCatalog } : {}),
    ...(checkCliUpdate ? { checkCliUpdate } : {}),
    setOption: async (id, value) => (onSet(id, value), { ok: true, snapshot }),
    invokeAction: async () => ({ ok: true, snapshot })
  }
  const pickedOptions =
    pick && (pick.model || pick.effort)
      ? { ...(pick.model && { model: pick.model }), ...(pick.effort && { effort: pick.effort }) }
      : undefined
  const harnessSwitch: NativeChatHarnessSwitchControl = {
    activeAgent: 'claude',
    selectedAgent: pick?.agent ?? 'claude',
    pendingSwitch: pick,
    ...(targetModelLabel ? { targetModelLabel } : {}),
    pickedTargetSelection: pick
      ? { agent: pick.agent, ...(pickedOptions && { options: pickedOptions }) }
      : undefined,
    switching: false,
    ...(target ? { target } : {}),
    ...(entries ? { entries } : {}),
    ...(unavailable ? { unavailable } : {}),
    switchTo: async (agent, options, modelLabel) => {
      onSwitch(agent, options)
      onSwitchWithLabel?.(agent, options, modelLabel)
      if (refuseSwitch) {
        return false
      }
      setTargetModelLabel(agent === 'claude' ? undefined : modelLabel)
      setPick(
        agent === 'claude'
          ? null
          : {
              agent,
              ...(options?.model ? { model: options.model } : {}),
              ...(options?.effort ? { effort: options.effort } : {})
            }
      )
      return true
    }
  }
  return (
    <TooltipProvider>
      <NativeChatSessionOptionPickers
        surface={surface}
        snapshot={snapshot}
        isWorking={false}
        harnessSwitch={harnessSwitch}
        defaultOpen={defaultOpen}
      />
    </TooltipProvider>
  )
}

const search = () => document.querySelector<HTMLInputElement>('[cmdk-input]')!

it('keeps the switching-off in-chat picker and trigger identical to main', () => {
  release.on = false
  const onSwitch = vi.fn()
  render(<Harness onSwitch={onSwitch} snapshot={[...LIVE, ...EFFORT_FAST]} />)
  expect(document.querySelector('[data-agent-launch-picker]')).toBeNull()
  expect(screen.queryByRole('tab')).toBeNull()
  expect(screen.getByRole('option', { name: /Sonnet 5\.5/ })).toBeTruthy()
  const trigger = screen.getByRole('button', {
    name: 'Model Sonnet 5.5 · Medium, Effort Med · Fast'
  })
  expect(trigger.querySelector('[data-agent-icon]')).toBeNull()
  expect(trigger.getAttribute('aria-description')).toBeNull()
  expect(trigger.querySelector('[data-composer-label]')?.textContent).toBe('Sonnet 5.5Med · Fast')
  expect(onSwitch).not.toHaveBeenCalled()
})

it('keeps the 216px whole-row list intact with a catalog warning across search and pending states', async () => {
  const listPx = () => {
    const row = document.querySelector<HTMLElement>('[data-agent-launch-setup]')?.parentElement
      ?.parentElement
    const px = Number(/^(\d+)px$/.exec(row?.style.height ?? '')?.[1])
    return px === 216 && px % 36 === 0 ? 'whole-216' : `cut ${row?.style.height}`
  }
  const warned = entry('claude', 'Claude', {
    catalog: {
      origin: 'probe',
      fetchedAt: 1,
      unavailable: { reason: 'agentCommandNotRunnable' },
      models: MODELS.claude.map((id) => ({ id, label: id, isDefault: false, efforts: [] }))
    }
  })
  render(<Harness entries={[warned, entry('codex', 'Codex')]} />)
  expect(document.querySelector('[data-slot="command-list"] [role="status"]')).toBeNull()
  const states = [listPx()]
  await act(async () => fireEvent.change(search(), { target: { value: 'GPT' } }))
  states.push(listPx())
  await act(async () => fireEvent.change(search(), { target: { value: '' } }))
  await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Codex' })))
  states.push(listPx())
  await act(async () => fireEvent.change(search(), { target: { value: 'GPT' } }))
  states.push(listPx())
  expect(states).toEqual(['whole-216', 'whole-216', 'whole-216', 'whole-216'])
})

it('labels the switching trigger with 12px icon, WCAG accessible name, and aria-description', () => {
  render(<Harness snapshot={[...LIVE, ...EFFORT_FAST]} />)
  const trigger = screen.getByRole('button', { name: 'Sonnet 5.5 Med Fast, Claude' })
  const label = trigger.querySelector('[data-composer-label]')!
  const icon = label.querySelector('[data-agent-icon="claude"]')
  expect(icon?.getAttribute('aria-hidden')).toBe('true')
  expect(icon?.querySelector('svg')?.getAttribute('width')).toBe('12')
  expect(label.textContent).toBe('Sonnet 5.5Med Fast')
  expect(trigger.getAttribute('aria-description')).toBe('Medium')

  cleanup()
  render(<Harness initialPick={{ agent: 'codex', model: 'GPT-6.2-Sol', effort: 'xhigh' }} />)
  expect(
    screen
      .getByRole('button', { name: 'GPT-6.2-Sol XHigh, Codex' })
      .getAttribute('aria-description')
  ).toBe('Extra high. Switches to Codex for your next message')

  cleanup()
  render(<Harness initialPick={{ agent: 'codex', model: 'GPT-6.2-Sol', effort: 'default' }} />)
  expect(screen.getByRole('button', { name: 'GPT-6.2-Sol, Codex' })).toBeTruthy()
})

it('browses on a rail click and switches on the next message for a searched model pick without live writes', async () => {
  const onSwitch = vi.fn()
  const onSet = vi.fn()
  render(<Harness onSwitch={onSwitch} onSet={onSet} />)
  await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Codex' })))
  expect(onSwitch).not.toHaveBeenCalled()
  await act(async () => fireEvent.change(search(), { target: { value: 'GPT-6.1 Terra' } }))
  await act(async () => fireEvent.keyDown(search(), { key: 'Enter' }))
  expect(onSwitch).toHaveBeenLastCalledWith('codex', { model: 'GPT-6.1 Terra' })
  expect(onSet).not.toHaveBeenCalled()
  expect(document.querySelector('[data-agent-launch-picker]')).toBeNull()
})

it('shows the pending switch footer and clears it on Cancel', async () => {
  const onSwitch = vi.fn()
  render(<Harness onSwitch={onSwitch} />)
  await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Codex' })))
  await act(async () => fireEvent.click(screen.getByRole('option', { name: 'GPT-6.2-Sol' })))
  expect(screen.getByRole('status').textContent).toContain('GPT-6.2-Sol')
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' })))
  expect(onSwitch).toHaveBeenLastCalledWith('claude', undefined)
  expect(screen.queryByRole('status')).toBeNull()
})

it('adds zero host-status listeners while closed and updates all three unavailable lock reasons live while open', async () => {
  const getVersion = vi.fn(() => Promise.resolve('1.4.295'))
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { updater: { getVersion } }
  })
  const hostEnv: PublicKnownRuntimeEnvironment = {
    id: 'env-old',
    name: 'Build Box',
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    runtimeId: null,
    endpoints: [],
    preferredEndpointId: ''
  }
  const statusWithVersion = (appVersion: string): RuntimeEnvironmentStatus => ({
    checkedAt: 1,
    appVersion,
    status: {
      runtimeId: 'rt-old',
      rendererGraphEpoch: 1,
      graphStatus: 'ready',
      authoritativeWindowId: null,
      liveTabCount: 0,
      liveLeafCount: 0,
      appVersion
    }
  })
  useAppStore.setState({
    runtimeEnvironments: [hostEnv],
    runtimeStatusByEnvironmentId: new Map([['env-old', statusWithVersion('1.4.294')]])
  })

  const subscribeSpy = vi.spyOn(appRuntimeStatusSubscriptions(), 'subscribeEntry')
  const unavailableUnsupported: NativeChatHarnessSwitchUnavailable = {
    environmentId: 'env-old',
    reason: 'host-unsupported'
  }
  const view = render(<Harness defaultOpen={false} unavailable={unavailableUnsupported} />)
  expect(subscribeSpy).not.toHaveBeenCalled()
  expect(getVersion).not.toHaveBeenCalled()

  const trigger = screen.getByRole('button', { name: /Sonnet 5\.5/ })
  await act(async () => fireEvent.keyDown(trigger, { key: 'ArrowDown' }))

  await waitFor(() => {
    const codexTab = screen.getByRole('tab', { name: 'Codex' })
    expect(codexTab.getAttribute('aria-disabled')).toBe('true')
    expect(codexTab.getAttribute('aria-description')).toBe(
      'Switching needs a newer version on Build Box'
    )
    expect(screen.getByRole('status').textContent).toBe(
      'Switching needs a newer version on Build Box'
    )
  })
  // The local host's pins pass no host id, which adds no listener.
  expect(subscribeSpy.mock.calls.filter(([id]) => id !== null)).toHaveLength(1)
  expect(getVersion).toHaveBeenCalledTimes(1)

  // Live host version update while open flips tooltip and footer from outdated to host-off.
  act(() => {
    useAppStore.setState({
      runtimeStatusByEnvironmentId: new Map([['env-old', statusWithVersion('1.4.295')]])
    })
  })
  await waitFor(() => {
    expect(screen.getByRole('tab', { name: 'Codex' }).getAttribute('aria-description')).toBe(
      "Build Box can't switch agents yet"
    )
    expect(screen.getByRole('status').textContent).toBe("Build Box can't switch agents yet")
  })

  // Missing host name falls back to the generic server-off reason.
  act(() => {
    useAppStore.setState({ runtimeEnvironments: [] })
  })
  await waitFor(() => {
    expect(screen.getByRole('tab', { name: 'Codex' }).getAttribute('aria-description')).toBe(
      "This server can't switch agents yet"
    )
    expect(screen.getByRole('status').textContent).toBe("This server can't switch agents yet")
  })

  // Live transition to unreachable updates tooltip and footer while open.
  act(() => {
    useAppStore.setState({ runtimeEnvironments: [hostEnv] })
  })
  view.rerender(
    <Harness
      defaultOpen={false}
      unavailable={{ environmentId: 'env-old', reason: 'host-unreachable' }}
    />
  )
  await waitFor(() => {
    expect(screen.getByRole('tab', { name: 'Codex' }).getAttribute('aria-description')).toBe(
      "Can't reach Build Box, so agents can't be switched right now"
    )
    expect(screen.getByRole('status').textContent).toBe(
      "Can't reach Build Box, so agents can't be switched right now"
    )
  })
})

it('keeps ready disabled stubs in the rail on an older remote host without surfacing their models in search', async () => {
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { updater: { getVersion: vi.fn(() => Promise.resolve('1.4.295')) } }
  })
  const hostEnv: PublicKnownRuntimeEnvironment = {
    id: 'env-old',
    name: 'Build Box',
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    runtimeId: null,
    endpoints: [],
    preferredEndpointId: ''
  }
  const hostStatus: RuntimeEnvironmentStatus = {
    checkedAt: 1,
    appVersion: '1.4.294',
    status: {
      runtimeId: 'rt-old',
      rendererGraphEpoch: 1,
      graphStatus: 'ready',
      authoritativeWindowId: null,
      liveTabCount: 0,
      liveLeafCount: 0,
      appVersion: '1.4.294'
    }
  }
  useAppStore.setState({
    runtimeEnvironments: [hostEnv],
    runtimeStatusByEnvironmentId: new Map([['env-old', hostStatus]])
  })
  observedRows.rows = [
    { kind: 'chat', agent: 'claude' },
    { kind: 'chat', agent: 'codex' },
    { kind: 'chat', agent: 'grok', setup: true }
  ]

  render(
    <Harness
      entries={null}
      unavailable={{ environmentId: 'env-old', reason: 'host-unsupported' }}
    />
  )

  expect(inventoryAgentsSeen.agents).toEqual(['claude'])
  const claudeTab = screen.getByRole('tab', { name: 'Claude' })
  expect(claudeTab.getAttribute('aria-selected')).toBe('true')
  expect(claudeTab.getAttribute('aria-disabled')).toBeNull()

  const codexTab = screen.getByRole('tab', { name: 'Codex' })
  await waitFor(() => {
    expect(codexTab.getAttribute('aria-disabled')).toBe('true')
    expect(codexTab.getAttribute('aria-description')).toBe(
      'Switching needs a newer version on Build Box'
    )
    expect(screen.getByRole('status').textContent).toBe(
      'Switching needs a newer version on Build Box'
    )
  })
  expect(screen.queryByRole('tab', { name: /Grok/ })).toBeNull()

  await act(async () => fireEvent.change(search(), { target: { value: 'codex' } }))
  expect(screen.getByText('No models match your search.')).toBeTruthy()
  await act(async () => fireEvent.change(search(), { target: { value: 'gpt' } }))
  expect(screen.getByText('No models match your search.')).toBeTruthy()
})

const codexSettledEntry = (extra?: Partial<AgentPickerEntry>): AgentPickerEntry =>
  entry('codex', 'Codex', {
    coherentCatalog: true,
    catalog: {
      origin: 'probe',
      fetchedAt: 1,
      listingNamesConfiguredModel: true,
      models: [
        {
          id: 'gpt-6.1-sol',
          label: 'GPT-6.1-Sol',
          isDefault: true,
          defaultEffort: 'xhigh',
          serviceTiers: [{ value: 'fast', label: 'Fast' }],
          efforts: [
            { value: 'low', label: 'Low' },
            { value: 'medium', label: 'Medium' },
            { value: 'xhigh', label: 'Extra high' }
          ]
        },
        {
          id: 'gpt-6.1-terra',
          label: 'GPT-6.1 Terra',
          isDefault: false,
          defaultEffort: 'medium',
          efforts: [
            { value: 'low', label: 'Low' },
            { value: 'medium', label: 'Medium' }
          ]
        }
      ]
    },
    catalogRead: 'settled',
    ...extra
  })

it('shows the browsed agent effort and speed footer staged until a model is picked', async () => {
  const onSwitchWithLabel = vi.fn()
  const onSet = vi.fn()
  render(
    <Harness
      onSwitchWithLabel={onSwitchWithLabel}
      onSet={onSet}
      entries={[entry('claude', 'Claude'), codexSettledEntry()]}
    />
  )
  await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Codex' })))
  expect(onSwitchWithLabel).not.toHaveBeenCalled()
  expect(onSet).not.toHaveBeenCalled()
  expect(document.querySelector('[data-agent-launch-setup] [data-current="true"]')).toBeNull()
  const footer = document.querySelector<HTMLElement>(
    '[data-agent-launch-picker] > [data-agent-launch-setup] > div:last-child'
  )
  expect(footer?.className).toContain('h-[38px]')
  expect(footer?.childElementCount).toBeGreaterThan(0)
  const slider = screen.getByRole('slider', { name: 'Effort' })
  expect(slider.getAttribute('aria-valuetext')).toBe('Extra high')
  expect(screen.getByRole('button', { name: 'Sonnet 5.5, Claude' })).toBeTruthy()

  // Adjusting effort and speed while browsing stages them locally without switching the active chat.
  await act(async () => fireEvent.keyDown(slider, { key: 'ArrowLeft' }))
  expect(slider.getAttribute('aria-valuetext')).toBe('Medium')
  const fastToggle = screen
    .getAllByRole('button', { name: 'Fast' })
    .find((button) => !button.hasAttribute('disabled'))
  expect(fastToggle).toBeTruthy()
  await act(async () => fireEvent.click(fastToggle!))
  expect(onSwitchWithLabel).not.toHaveBeenCalled()
  expect(onSet).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: 'Sonnet 5.5, Claude' })).toBeTruthy()

  // Clicking a model on the browsed tab commits the switch with the staged effort and speed.
  await act(async () => fireEvent.click(screen.getByRole('option', { name: 'GPT-6.1-Sol' })))
  expect(onSwitchWithLabel).toHaveBeenLastCalledWith(
    'codex',
    { model: 'gpt-6.1-sol', effort: 'medium', serviceTier: 'fast' },
    'GPT-6.1-Sol'
  )
  expect(screen.getByRole('button', { name: 'GPT-6.1-Sol Med, Codex' })).toBeTruthy()
  expect(screen.getByRole('option', { name: 'GPT-6.1-Sol' }).getAttribute('data-current')).toBe(
    'true'
  )

  // Switching tabs after committing preserves the committed model and effort.
  await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Claude' })))
  await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Codex' })))
  expect(screen.getByRole('option', { name: 'GPT-6.1-Sol' }).getAttribute('data-current')).toBe(
    'true'
  )
  expect(screen.getByRole('slider', { name: 'Effort' }).getAttribute('aria-valuetext')).toBe(
    'Medium'
  )
})

it('discards staged browsed effort when switching back to the active tab without closing', async () => {
  const onSwitchWithLabel = vi.fn()
  const onSet = vi.fn()
  render(
    <Harness
      onSwitchWithLabel={onSwitchWithLabel}
      onSet={onSet}
      entries={[entry('claude', 'Claude'), codexSettledEntry()]}
    />
  )
  await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Codex' })))
  const slider = screen.getByRole('slider', { name: 'Effort' })
  expect(slider.getAttribute('aria-valuetext')).toBe('Extra high')
  await act(async () => fireEvent.keyDown(slider, { key: 'ArrowLeft' }))
  expect(slider.getAttribute('aria-valuetext')).toBe('Medium')

  // Switching back to the active Claude tab and revisiting Codex resets uncommitted edits.
  await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Claude' })))
  expect(onSwitchWithLabel).not.toHaveBeenCalled()
  expect(onSet).not.toHaveBeenCalled()
  await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Codex' })))
  expect(screen.getByRole('slider', { name: 'Effort' }).getAttribute('aria-valuetext')).toBe(
    'Extra high'
  )
  expect(onSwitchWithLabel).not.toHaveBeenCalled()
  expect(onSet).not.toHaveBeenCalled()
})

it('discards staged browsed effort on tab switch even after a refused model pick', async () => {
  const onSwitchWithLabel = vi.fn()
  render(
    <Harness
      onSwitchWithLabel={onSwitchWithLabel}
      refuseSwitch
      entries={[entry('claude', 'Claude'), codexSettledEntry()]}
    />
  )
  await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Codex' })))
  await act(async () => fireEvent.click(screen.getByRole('option', { name: 'GPT-6.1-Sol' })))
  expect(onSwitchWithLabel).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('button', { name: 'Sonnet 5.5, Claude' })).toBeTruthy()

  const slider = screen.getByRole('slider', { name: 'Effort' })
  expect(slider.getAttribute('aria-valuetext')).toBe('Extra high')
  await act(async () => fireEvent.keyDown(slider, { key: 'ArrowLeft' }))
  expect(slider.getAttribute('aria-valuetext')).toBe('Medium')

  await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Claude' })))
  await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Codex' })))
  expect(screen.getByRole('slider', { name: 'Effort' }).getAttribute('aria-valuetext')).toBe(
    'Extra high'
  )
})

it('discards staged browsed effort when closing and reopening without picking a model', async () => {
  const onSwitchWithLabel = vi.fn()
  const onSet = vi.fn()
  render(
    <Harness
      onSwitchWithLabel={onSwitchWithLabel}
      onSet={onSet}
      entries={[entry('claude', 'Claude'), codexSettledEntry()]}
    />
  )
  await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Codex' })))
  const slider = screen.getByRole('slider', { name: 'Effort' })
  await act(async () => fireEvent.keyDown(slider, { key: 'ArrowLeft' }))
  expect(slider.getAttribute('aria-valuetext')).toBe('Medium')

  // Closing and reopening the popover discards the browsed draft cleanly.
  await act(async () =>
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
  )
  expect(document.querySelector('[data-agent-launch-picker]')).toBeNull()
  const trigger = screen.getByRole('button', { name: 'Sonnet 5.5, Claude' })
  await act(async () => fireEvent.keyDown(trigger, { key: 'ArrowDown' }))
  await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Codex' })))
  expect(screen.getByRole('slider', { name: 'Effort' }).getAttribute('aria-valuetext')).toBe(
    'Extra high'
  )
  expect(onSwitchWithLabel).not.toHaveBeenCalled()
  expect(onSet).not.toHaveBeenCalled()
})

it('commits a browsed agent configured unlisted model on click', async () => {
  const onSwitchWithLabel = vi.fn()
  render(
    <Harness
      onSwitchWithLabel={onSwitchWithLabel}
      entries={[
        entry('claude', 'Claude'),
        codexSettledEntry({ structured: { model: 'gpt-custom-unlisted' } })
      ]}
    />
  )
  await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Codex' })))
  expect(onSwitchWithLabel).not.toHaveBeenCalled()
  const unlisted = screen.getByRole('option', { name: 'gpt-custom-unlisted' })
  expect(unlisted.getAttribute('data-current')).toBe('false')

  await act(async () => fireEvent.click(unlisted))
  expect(onSwitchWithLabel).toHaveBeenLastCalledWith(
    'codex',
    { model: 'gpt-custom-unlisted' },
    undefined
  )
  expect(screen.getByRole('button', { name: 'gpt-custom-unlisted, Codex' })).toBeTruthy()
  expect(
    screen.getByRole('option', { name: 'gpt-custom-unlisted' }).getAttribute('data-current')
  ).toBe('true')
})

it('marks the empty-catalog default row current only when no explicit model is selected', async () => {
  const emptyCatalog: AgentPickerEntry['catalog'] = {
    origin: 'probe',
    fetchedAt: 1,
    listingNamesConfiguredModel: true,
    models: []
  }

  render(
    <Harness
      entries={[
        entry('claude', 'Claude'),
        codexSettledEntry({
          catalog: emptyCatalog,
          structured: { model: 'gpt-custom-unlisted' }
        })
      ]}
    />
  )
  await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Codex' })))
  await act(async () =>
    fireEvent.click(screen.getByRole('option', { name: 'gpt-custom-unlisted' }))
  )
  expect(
    screen.getByRole('option', { name: 'gpt-custom-unlisted' }).getAttribute('data-current')
  ).toBe('true')
  expect(screen.getByRole('option', { name: 'Codex default' }).getAttribute('data-current')).toBe(
    'false'
  )
  expect(document.querySelectorAll('[data-agent-launch-setup] [data-current="true"]')).toHaveLength(
    1
  )

  cleanup()
  render(
    <Harness entries={[entry('claude', 'Claude'), codexSettledEntry({ catalog: emptyCatalog })]} />
  )
  await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Codex' })))
  expect(screen.getByRole('option', { name: 'Codex default' }).getAttribute('data-current')).toBe(
    'false'
  )
  await act(async () => fireEvent.click(screen.getByRole('option', { name: 'Codex default' })))
  expect(screen.getByRole('option', { name: 'Codex default' }).getAttribute('data-current')).toBe(
    'true'
  )
  expect(document.querySelectorAll('[data-agent-launch-setup] [data-current="true"]')).toHaveLength(
    1
  )
})

it('resolves CLI updates per displayed pane, uses selectedAgent initially, suppresses empty search on match, and reloads non-active catalog on update', async () => {
  const localTarget = { kind: 'local' as const }
  const origRun = useAppStore.getState().runAgentCliUpdate
  const origCheck = useAppStore.getState().checkAgentCliUpdatesOnOpen
  const runAgentCliUpdate = vi.fn().mockResolvedValue(true)
  const checkOnOpen = vi.fn().mockResolvedValue(undefined)
  const demandModelCatalog = vi.fn()
  const checkActiveCliUpdate = vi.fn()
  const scoped = (agent: string) => [localTarget, { agents: [agent], refreshModelList: true }]
  const update = {
    agent: 'codex' as const,
    installedVersion: '0.172.0',
    latestVersion: '0.173.0',
    command: 'codex update',
    runnable: true,
    models: [{ id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra', minVersion: '0.173.0' }]
  }
  useAppStore.setState({
    agentCliUpdates: new Map([['', { updates: [update], runs: {} }]]),
    runAgentCliUpdate,
    checkAgentCliUpdatesOnOpen: checkOnOpen
  })
  try {
    render(
      <Harness
        target={localTarget}
        initialPick={{ agent: 'codex', model: 'GPT-6.2-Sol' }}
        entries={[
          entry('claude', 'Claude', { ownerKey: 'owner-1' }),
          entry('codex', 'Codex', { ownerKey: 'owner-1' })
        ]}
        demandModelCatalog={demandModelCatalog}
        checkCliUpdate={checkActiveCliUpdate}
      />
    )
    const prompt = document.querySelector('[data-cli-update-prompt="codex"]')!
    expect(prompt.textContent).toContain('Requires Codex CLI 0.173.0+')
    expect(prompt.querySelector('[data-cli-update-model="gpt-6.3-astra"]')?.textContent).toBe(
      'GPT-6.3-Astra'
    )
    // Placed inside the right-hand model CommandList (above the Effort footer, never spanning the rail).
    expect(document.querySelector('[cmdk-list]')?.contains(prompt)).toBe(true)
    // Opening on the kept Codex pick asks for Codex alone; the hidden active Claude waits for its pane.
    expect(demandModelCatalog).toHaveBeenCalledTimes(1)
    expect(checkActiveCliUpdate).not.toHaveBeenCalled()
    expect(checkOnOpen.mock.calls).toEqual([scoped('codex')])
    await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Claude' })))
    expect(checkOnOpen.mock.calls).toEqual([scoped('codex'), scoped('claude')])
    expect(document.querySelector('[data-cli-update-prompt]')).toBeNull()
    await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Codex' })))
    await act(async () => fireEvent.change(search(), { target: { value: 'gpt-6.3' } }))
    expect(document.querySelector('[data-cli-update-prompt="codex"]')).toBeTruthy()
    expect(screen.queryByText('No models match your search.')).toBeNull()
    await act(async () => fireEvent.change(search(), { target: { value: 'no-such-model' } }))
    expect(document.querySelector('[data-cli-update-prompt="codex"]')).toBeNull()
    expect(screen.getByText('No models match your search.')).toBeTruthy()
    await act(async () => fireEvent.change(search(), { target: { value: '' } }))
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Update' })))
    expect(runAgentCliUpdate).toHaveBeenCalledWith(localTarget, 'codex')
    expect(forgetHostModelCatalogSnapshots).toHaveBeenCalledWith(localTarget, ['codex'])
    expect(retryAgentPickerCatalog).toHaveBeenCalledWith('owner-1', 'codex', true)
    // Unready/absent retained pick falls back to active Claude pane without showing Codex's prompt.
    cleanup()
    checkOnOpen.mockClear()
    render(
      <Harness
        target={localTarget}
        initialPick={{ agent: 'codex', model: 'GPT-6.2-Sol' }}
        entries={[entry('claude', 'Claude', { ownerKey: 'owner-1' })]}
      />
    )
    expect(document.querySelector('[data-cli-update-prompt]')).toBeNull()
    expect(checkOnOpen.mock.calls).toEqual([scoped('claude')])
    // Browsing to Codex from an active Claude pane requests a scoped check for Codex.
    cleanup()
    checkOnOpen.mockClear()
    render(
      <Harness
        target={localTarget}
        entries={[entry('claude', 'Claude'), entry('codex', 'Codex')]}
      />
    )
    expect(checkOnOpen.mock.calls).toEqual([scoped('claude')])
    await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Codex' })))
    expect(checkOnOpen.mock.calls).toEqual([scoped('claude'), scoped('codex')])
    // Without the agent switcher, the picker asks for the chat's own agent itself.
    cleanup()
    release.on = false
    render(<Harness checkCliUpdate={checkActiveCliUpdate} />)
    expect(checkActiveCliUpdate).toHaveBeenCalledTimes(1)
  } finally {
    useAppStore.setState({ runAgentCliUpdate: origRun, checkAgentCliUpdatesOnOpen: origCheck })
  }
})
