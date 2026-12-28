import { defineFixture } from '../../../component-fixtures/component-fixture'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import type { AppState } from '../../../store/types'
import { useAppStore } from '../../../store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { normalizeStatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import { UsageRosterPanel } from './UsageRosterPanel'
import { isUsageOptionsMenuTarget } from './status-bar-menu-handoff'
import {
  selectUsageMachineLabel,
  useUsageMachine,
  type UsageMachineView
} from './use-usage-host-options'

const NOW = Date.now()
const HOUR = 3_600_000
const BUILD_BOX = toRuntimeExecutionHostId('env-build-box')
const MACHINE_ROWS = [
  { id: 'env-build-box', name: 'build-box' },
  { id: 'env-gpu-runner', name: 'gpu-runner' }
]
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture machines need only id and name for labels.
const MACHINES = MACHINE_ROWS as unknown as AppState['runtimeEnvironments']

function provider(
  id: ProviderRateLimits['provider'],
  session: number,
  weekly: number
): ProviderRateLimits {
  return {
    provider: id,
    session: {
      usedPercent: session,
      windowMinutes: 300,
      resetsAt: NOW + 2 * HOUR,
      resetDescription: null
    },
    weekly: {
      usedPercent: weekly,
      windowMinutes: 10_080,
      resetsAt: NOW + 50 * HOUR,
      resetDescription: null
    },
    updatedAt: NOW - 30_000,
    error: null,
    status: 'ok'
  }
}

const PROVIDERS = [provider('claude', 18, 42), provider('codex', 7, 23)]
const noop = (): void => {}

// Why: the follow machine comes from the focused workspace, which fixtures do not seed.
function Harness({ follow }: { follow: ExecutionHostId }): React.JSX.Element {
  const { pickedHostId, hasOtherMachines } = useUsageMachine()
  const shownHostId = pickedHostId ?? follow
  const followLabel = useAppStore((s) => selectUsageMachineLabel(s, follow))
  const shownLabel = useAppStore((s) => selectUsageMachineLabel(s, shownHostId))
  const mode = normalizeStatusBarUsageMode(useAppStoreKey('statusBarUsageMode'))
  const machine: UsageMachineView = {
    pickedHostId,
    followHostId: follow,
    followLabel,
    shownHostId,
    shownLabel,
    hasOtherMachines
  }
  return (
    <div className="h-[460px] bg-background p-3">
      <DropdownMenu defaultOpen modal={false}>
        <DropdownMenuTrigger data-fixture-popover-trigger="">Usage</DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          variant="picker"
          className="w-[440px]"
          data-fixture-popover=""
          // Same guard as the status-bar popover.
          onInteractOutside={(event) => {
            if (isUsageOptionsMenuTarget(event.target)) {
              event.preventDefault()
            }
          }}
        >
          <UsageRosterPanel
            providers={PROVIDERS}
            resolveDisplay={() => 'used'}
            machine={machine}
            statusBarUsageMode={mode}
            isRefreshing={false}
            onRefresh={noop}
            onOpenProvider={noop}
            onSignIn={noop}
            canSignIn={() => false}
            onManageAccounts={noop}
            onUsageDetails={noop}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 250))
const press = (selector: string) =>
  document
    .querySelector<HTMLElement>(selector)
    ?.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
    )

async function openOptions(): Promise<void> {
  await settle()
  press('[aria-label="Usage options"]')
  await settle()
}

async function openMachineList(): Promise<void> {
  await settle()
  document.querySelector<HTMLElement>('[data-usage-machine-trigger]')?.click()
  await settle()
}

function machineFixture(
  follow: ExecutionHostId,
  store: Partial<AppState>,
  interact: () => Promise<void>
) {
  return defineFixture({ width: 520, store, render: () => <Harness follow={follow} />, interact })
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture settings need only machineName for local label.
const SEEDED_SETTINGS = { machineName: 'MacBook Pro' } as unknown as AppState['settings']
const REMOTE: Partial<AppState> = {
  runtimeEnvironments: MACHINES,
  usageMachine: null,
  statusBarUsageMode: 'compact',
  settings: SEEDED_SETTINGS
}

export const localOnlyMenu = machineFixture(
  LOCAL_EXECUTION_HOST_ID,
  { runtimeEnvironments: [], usageMachine: null, settings: SEEDED_SETTINGS },
  openOptions
)
export const followingRemoteHeader = machineFixture(BUILD_BOX, REMOTE, settle)
export const followingRemoteList = machineFixture(BUILD_BOX, REMOTE, openMachineList)
export const pickedLocalOnRemote = machineFixture(
  BUILD_BOX,
  {
    runtimeEnvironments: MACHINES,
    usageMachine: LOCAL_EXECUTION_HOST_ID,
    settings: SEEDED_SETTINGS
  },
  openMachineList
)
export const pickedRemoteOnLocal = machineFixture(
  LOCAL_EXECUTION_HOST_ID,
  { runtimeEnvironments: MACHINES, usageMachine: BUILD_BOX, settings: SEEDED_SETTINGS },
  openMachineList
)
