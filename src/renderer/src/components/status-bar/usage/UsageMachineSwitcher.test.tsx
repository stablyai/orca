// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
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

function seedStore(environments: { id: string; name: string }[], machineName = 'MacBook Pro') {
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test machines only read id and name.
    runtimeEnvironments: environments as unknown as AppState['runtimeEnvironments'],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test settings only read machineName and host overrides.
    settings: { machineName } as unknown as AppState['settings'],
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
            onStatusBarUsageModeChange={() => {}}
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

    // Re-open and select the active workspace's machine to resume following (null).
    fireEvent.click(trigger!)
    fireEvent.click(document.querySelector<HTMLElement>(`[data-machine-option="${M4_AIR}"]`)!)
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
  expect(screen.getAllByRole('option').length).toBe(23)

  fireEvent.change(searchInput, { target: { value: 'us-west-2' } })
  const filtered = screen.getAllByRole('option')
  expect(filtered.length).toBe(1)
  expect(filtered[0].textContent).toContain('long-production-linux-workstation-us-west-2')
})
