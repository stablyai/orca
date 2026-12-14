// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '../../ui/dropdown-menu'
import { TooltipProvider } from '../../ui/tooltip'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { UsageRosterPanel } from './UsageRosterPanel'
import type { UsageMachineView } from './use-usage-host-options'

vi.mock('./usage-meter', () => ({
  UsageDisplayToggle: () => null,
  UsageBar: () => null,
  UsageValue: () => null
}))

const M4_AIR = toRuntimeExecutionHostId('env-m4-air')
const GPU_01 = toRuntimeExecutionHostId('env-gpu-01')

function seedStore(
  environments: { id: string; name: string }[],
  options: {
    machineName?: string
    statuses?: Map<string, { status: null }>
  } = {}
) {
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test machines only read id and name.
    runtimeEnvironments: environments as unknown as AppState['runtimeEnvironments'],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test settings only read machineName and host overrides.
    settings: {
      machineName: options.machineName ?? 'MacBook Pro'
    } as unknown as AppState['settings'],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test status entries only read disconnected status.
    runtimeStatusByEnvironmentId: (options.statuses ??
      new Map()) as unknown as AppState['runtimeStatusByEnvironmentId'],
    usageMachine: null
  })
}

function renderPanel(machine: UsageMachineView) {
  return render(
    <TooltipProvider>
      <DropdownMenu open>
        <DropdownMenuTrigger>Usage</DropdownMenuTrigger>
        <DropdownMenuContent>
          <UsageRosterPanel
            providers={[]}
            display="used"
            machine={machine}
            statusBarUsageMode="compact"
            isRefreshing={false}
            onRefresh={() => {}}
            onOpenProvider={() => {}}
            onSignIn={() => {}}
            canSignIn={() => false}
            onManageAccounts={() => {}}
            onUsageDetails={() => {}}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </TooltipProvider>
  )
}

beforeEach(() => {
  vi.restoreAllMocks()
})

afterEach(() => {
  cleanup()
})

it('hides the switcher when local-only and places Refresh beside Usage options on the right', () => {
  seedStore([])
  renderPanel({
    pickedHostId: null,
    followHostId: LOCAL_EXECUTION_HOST_ID,
    followLabel: 'MacBook Pro',
    shownHostId: LOCAL_EXECUTION_HOST_ID,
    shownLabel: 'MacBook Pro',
    hasOtherMachines: false
  })

  expect(document.querySelector('[data-usage-machine-trigger]')).toBeNull()
  expect(screen.getByText(/all agents/i)).toBeTruthy()

  const refreshBtn = screen.getByLabelText('Refresh rate limits')
  const optionsBtn = screen.getByLabelText('Usage options')
  expect(refreshBtn.parentElement).toBe(optionsBtn.parentElement)
  expect(
    refreshBtn.compareDocumentPosition(optionsBtn) & Node.DOCUMENT_POSITION_FOLLOWING
  ).toBeTruthy()
})

it('renders real machine names with Local/Active badges, no generic rows, and switches pick vs follow', () => {
  const originalSetUsageMachine = useAppStore.getState().setUsageMachine
  const setUsageMachine = vi.fn()
  seedStore([
    { id: 'env-m4-air', name: 'm4-air' },
    { id: 'env-gpu-01', name: 'gpu-01' }
  ])
  useAppStore.setState({ setUsageMachine })
  try {
    renderPanel({
      pickedHostId: null,
      followHostId: M4_AIR,
      followLabel: 'm4-air',
      shownHostId: M4_AIR,
      shownLabel: 'm4-air',
      hasOtherMachines: true
    })

    const trigger = document.querySelector<HTMLElement>('[data-usage-machine-trigger]')
    expect(trigger).not.toBeNull()
    expect(trigger?.textContent).toContain('m4-air')

    fireEvent.click(trigger!)

    const picker = document.querySelector('[data-usage-machine-picker]')
    expect(picker).not.toBeNull()
    expect(picker?.textContent).toContain('MacBook Pro')
    expect(picker?.textContent).toContain('Local')
    expect(picker?.textContent).toContain('m4-air')
    expect(picker?.textContent).toContain('Active')
    expect(picker?.textContent).not.toContain('Current workspace')
    expect(picker?.textContent).not.toContain('This computer')

    // Selecting another machine pins it.
    fireEvent.click(document.querySelector<HTMLElement>(`[data-machine-option="${GPU_01}"]`)!)
    expect(setUsageMachine).toHaveBeenCalledWith(GPU_01)

    // Re-open: picking the active workspace's machine pins it; Follow active workspace resumes following.
    fireEvent.click(trigger!)
    fireEvent.click(document.querySelector<HTMLElement>(`[data-machine-option="${M4_AIR}"]`)!)
    expect(setUsageMachine).toHaveBeenCalledWith(M4_AIR)
    fireEvent.click(trigger!)
    fireEvent.click(document.querySelector<HTMLElement>('[data-machine-option="follow"]')!)
    expect(setUsageMachine).toHaveBeenCalledWith(null)
  } finally {
    useAppStore.setState({ setUsageMachine: originalSetUsageMachine })
  }
})

it('shows inline filter search for 20+ machines and narrows matching options', () => {
  const manyRemotes = Array.from({ length: 22 }, (_, i) => ({
    id: `env-node-${i + 1}`,
    name: i === 14 ? 'long-production-linux-workstation-us-west-2' : `worker-node-${i + 1}`
  }))
  seedStore(manyRemotes)
  renderPanel({
    pickedHostId: null,
    followHostId: toRuntimeExecutionHostId('env-node-1'),
    followLabel: 'worker-node-1',
    shownHostId: toRuntimeExecutionHostId('env-node-1'),
    shownLabel: 'worker-node-1',
    hasOtherMachines: true
  })

  fireEvent.click(document.querySelector<HTMLElement>('[data-usage-machine-trigger]')!)

  const searchInput = screen.getByLabelText('Filter machines…')
  expect(searchInput).toBeTruthy()
  expect(screen.getAllByRole('option').length).toBe(24)

  fireEvent.change(searchInput, { target: { value: 'us-west-2' } })
  const filtered = screen.getAllByRole('option')
  expect(filtered.length).toBe(2)
  expect(filtered[1].textContent).toContain('long-production-linux-workstation-us-west-2')
  // A typed filter puts Enter on the first match, not on Follow active workspace.
  expect(searchInput.getAttribute('aria-activedescendant')).toBe(filtered[1].id)

  // Closing and reopening a 7+ machine picker resets the prior search query.
  const trigger = document.querySelector<HTMLElement>('[data-usage-machine-trigger]')!
  fireEvent.keyDown(document.querySelector<HTMLElement>('[data-usage-machine-picker]')!, {
    key: 'Escape'
  })
  fireEvent.click(trigger)
  const reopenedSearch = screen.getByLabelText<HTMLInputElement>('Filter machines…')
  expect(reopenedSearch.value).toBe('')
  expect(screen.getAllByRole('option').length).toBe(24)

  // When machine count drops to <= 6, the search bar hides and stale query no longer filters options.
  fireEvent.change(reopenedSearch, { target: { value: 'us-west-2' } })
  act(() => {
    seedStore([
      { id: 'env-m4-air', name: 'm4-air' },
      { id: 'env-gpu-01', name: 'gpu-01' }
    ])
  })
  expect(screen.queryByLabelText('Filter machines…')).toBeNull()
  expect(screen.getAllByRole('option').length).toBe(4)
})

it('ignores IME-owned keys in the machine filter so composition Enter does not switch machines', () => {
  const originalSetUsageMachine = useAppStore.getState().setUsageMachine
  const setUsageMachine = vi.fn()
  const manyRemotes = Array.from({ length: 7 }, (_, i) => ({
    id: `env-node-${i + 1}`,
    name: `worker-node-${i + 1}`
  }))
  seedStore(manyRemotes)
  useAppStore.setState({ setUsageMachine })
  try {
    renderPanel({
      pickedHostId: null,
      followHostId: toRuntimeExecutionHostId('env-node-1'),
      followLabel: 'worker-node-1',
      shownHostId: toRuntimeExecutionHostId('env-node-1'),
      shownLabel: 'worker-node-1',
      hasOtherMachines: true
    })

    fireEvent.click(document.querySelector<HTMLElement>('[data-usage-machine-trigger]')!)
    const searchInput = screen.getByLabelText('Filter machines…')
    fireEvent.keyDown(searchInput, { key: 'Enter', keyCode: 229 })

    expect(setUsageMachine).not.toHaveBeenCalled()
    expect(document.querySelector('[data-usage-machine-picker]')).not.toBeNull()
  } finally {
    useAppStore.setState({ setUsageMachine: originalSetUsageMachine })
  }
})

it('matches decomposed machine names against composed filter text', () => {
  const manyRemotes = Array.from({ length: 7 }, (_, i) => ({
    id: `env-node-${i + 1}`,
    name: i === 2 ? 'Café Studio' : `worker-node-${i + 1}`
  }))
  seedStore(manyRemotes)
  renderPanel({
    pickedHostId: null,
    followHostId: toRuntimeExecutionHostId('env-node-1'),
    followLabel: 'worker-node-1',
    shownHostId: toRuntimeExecutionHostId('env-node-1'),
    shownLabel: 'worker-node-1',
    hasOtherMachines: true
  })

  fireEvent.click(document.querySelector<HTMLElement>('[data-usage-machine-trigger]')!)
  fireEvent.change(screen.getByLabelText('Filter machines…'), {
    target: { value: 'Café' }
  })

  const filtered = screen.getAllByRole('option')
  expect(filtered.length).toBe(2)
  expect(filtered[1].textContent).toContain('Café Studio')
})

it('keeps a disconnected active workspace host listed while pinned to Local', () => {
  const originalSetUsageMachine = useAppStore.getState().setUsageMachine
  const setUsageMachine = vi.fn()
  seedStore(
    [
      { id: 'env-m4-air', name: 'm4-air' },
      { id: 'env-gpu-01', name: 'gpu-01' }
    ],
    {
      statuses: new Map([
        ['env-m4-air', { status: null }],
        ['env-gpu-01', { status: null }]
      ])
    }
  )
  useAppStore.setState({ setUsageMachine })
  try {
    renderPanel({
      pickedHostId: LOCAL_EXECUTION_HOST_ID,
      followHostId: M4_AIR,
      followLabel: 'm4-air',
      shownHostId: LOCAL_EXECUTION_HOST_ID,
      shownLabel: 'MacBook Pro',
      hasOtherMachines: true
    })

    fireEvent.click(document.querySelector<HTMLElement>('[data-usage-machine-trigger]')!)

    const activeRow = document.querySelector<HTMLElement>(`[data-machine-option="${M4_AIR}"]`)
    expect(activeRow).not.toBeNull()
    expect(activeRow?.textContent).toContain('m4-air')
    expect(activeRow?.textContent).toContain('Active')
    // Other disconnected remotes remain hidden.
    expect(document.querySelector(`[data-machine-option="${GPU_01}"]`)).toBeNull()
  } finally {
    useAppStore.setState({ setUsageMachine: originalSetUsageMachine })
  }
})

it('offers Follow active workspace first to clear a pin when the active workspace owner is unresolved', () => {
  const originalSetUsageMachine = useAppStore.getState().setUsageMachine
  const setUsageMachine = vi.fn()
  seedStore([{ id: 'env-m4-air', name: 'm4-air' }])
  useAppStore.setState({ setUsageMachine })
  try {
    renderPanel({
      pickedHostId: LOCAL_EXECUTION_HOST_ID,
      followHostId: null,
      followLabel: null,
      shownHostId: LOCAL_EXECUTION_HOST_ID,
      shownLabel: 'MacBook Pro',
      hasOtherMachines: true
    })

    fireEvent.click(document.querySelector<HTMLElement>('[data-usage-machine-trigger]')!)

    const followRow = screen.getAllByRole('option')[0]
    expect(followRow.getAttribute('data-machine-option')).toBe('follow')
    fireEvent.click(followRow)
    expect(setUsageMachine).toHaveBeenCalledWith(null)
  } finally {
    useAppStore.setState({ setUsageMachine: originalSetUsageMachine })
  }
})

it('supports Arrow/End/Home + Space/Enter selection, Escape focus restore, and resets stale query on reopen', async () => {
  const originalSetUsageMachine = useAppStore.getState().setUsageMachine
  const setUsageMachine = vi.fn()
  seedStore([
    { id: 'env-m4-air', name: 'm4-air' },
    { id: 'env-gpu-01', name: 'gpu-01' }
  ])
  useAppStore.setState({ setUsageMachine })
  try {
    renderPanel({
      pickedHostId: null,
      followHostId: M4_AIR,
      followLabel: 'm4-air',
      shownHostId: M4_AIR,
      shownLabel: 'm4-air',
      hasOtherMachines: true
    })

    const trigger = document.querySelector<HTMLElement>('[data-usage-machine-trigger]')!
    fireEvent.click(trigger)
    const picker = document.querySelector<HTMLElement>('[data-usage-machine-picker]')!
    expect(picker.className).toContain('z-[80]')

    // ArrowDown three times moves DOM focus from Follow to gpu-01; Space selects it.
    fireEvent.keyDown(picker, { key: 'ArrowDown' })
    fireEvent.keyDown(picker, { key: 'ArrowDown' })
    fireEvent.keyDown(picker, { key: 'ArrowDown' })
    expect(document.activeElement?.getAttribute('data-machine-option')).toBe(GPU_01)
    fireEvent.keyDown(document.activeElement!, { key: ' ' })
    expect(setUsageMachine).toHaveBeenCalledWith(GPU_01)

    // Reopen, jump with End then Home, press Enter on Follow active workspace.
    fireEvent.click(trigger)
    const reopened = document.querySelector<HTMLElement>('[data-usage-machine-picker]')!
    fireEvent.keyDown(reopened, { key: 'End' })
    expect(document.activeElement?.getAttribute('data-machine-option')).toBe(GPU_01)
    fireEvent.keyDown(reopened, { key: 'Home' })
    expect(document.activeElement?.getAttribute('data-machine-option')).toBe('follow')
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' })
    expect(setUsageMachine).toHaveBeenCalledWith(null)

    // Escape closes picker and restores focus to trigger.
    fireEvent.click(trigger)
    fireEvent.keyDown(document.querySelector<HTMLElement>('[data-usage-machine-picker]')!, {
      key: 'Escape'
    })
    expect(document.querySelector('[data-usage-machine-picker]')).toBeNull()
    await waitFor(() => {
      expect(document.activeElement).toBe(trigger)
    })
  } finally {
    useAppStore.setState({ setUsageMachine: originalSetUsageMachine })
  }
})
