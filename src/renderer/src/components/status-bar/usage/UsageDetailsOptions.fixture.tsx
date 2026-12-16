import { defineFixture } from '../../../component-fixtures/component-fixture'
import { Dialog } from '@/components/ui/dialog'
import type { AppState } from '../../../store/types'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsageDetailsView } from '../../../../../shared/agent-usage/display/usage-details-view'
import { normalizeUsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { LOCAL_USAGE_READINGS_HOST_ID } from '../../../../../shared/agent-usage/rate-limits/usage-readings-types'
import { UsageDetailsDialogFrame } from './UsageDetailsDialog'
import { UsageDetailsSubContentView } from './UsageDetailsSubContent'
import { buildSingleProviderAccountRow, buildUsageDetailsSection } from './usage-details-model'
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
const noop = (): void => {}
const MACHINE_LABEL_FIELDS = [
  'settings',
  'runtimeEnvironments',
  'runtimeStatusByEnvironmentId',
  'sshTargetLabels',
  'removedSshTargetLabels',
  'sshStateByEnvironment'
] as const

function provider(
  id: ProviderRateLimits['provider'],
  email: string,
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
    usageMetadata: { source: 'oauth', account: { id: null, email } },
    updatedAt: NOW - 60_000,
    error: null,
    status: 'ok'
  }
}

const PROVIDERS = [
  provider('claude', 'mia@example.test', 18, 42),
  provider('codex', 'ben@example.test', 7, 23)
]

// Why: the follow machine comes from the focused workspace, which fixtures do not seed.
function Harness({
  follow,
  view
}: {
  follow: ExecutionHostId
  view: UsageDetailsView
}): React.JSX.Element {
  const { pickedHostId, hasOtherMachines } = useUsageMachine()
  const shownHostId = pickedHostId ?? follow
  const followLabel = useAppStoreFields(MACHINE_LABEL_FIELDS, (s) =>
    selectUsageMachineLabel(s, follow)
  )
  const shownLabel = useAppStoreFields(MACHINE_LABEL_FIELDS, (s) =>
    selectUsageMachineLabel(s, shownHostId)
  )
  const display = useAppStoreKey('usagePercentageDisplay', normalizeUsagePercentageDisplay)
  const machine: UsageMachineView = {
    pickedHostId,
    followHostId: follow,
    followLabel,
    shownHostId,
    shownLabel,
    hasOtherMachines
  }
  const remote = shownHostId !== LOCAL_EXECUTION_HOST_ID
  const sections = PROVIDERS.map((p) =>
    buildUsageDetailsSection(p, [buildSingleProviderAccountRow(p, NOW)], display, NOW)
  )
  return (
    <Dialog defaultOpen>
      <UsageDetailsDialogFrame
        view={view}
        onViewChange={noop}
        hasCharts
        lastUpdatedAt={NOW - 60_000}
        machine={machine}
      >
        <UsageDetailsSubContentView
          sections={sections}
          display={display}
          view={view}
          // A remote machine keeps no reading history yet, so its lookup finds none.
          readings={{ version: 1, series: {} }}
          readingsHostId={remote ? 'env-build-box' : LOCAL_USAGE_READINGS_HOST_ID}
          now={NOW}
          canSignIn={() => false}
          onSignIn={noop}
          onManageAccounts={noop}
        />
      </UsageDetailsDialogFrame>
    </Dialog>
  )
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 300))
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

async function openSwitcher(): Promise<void> {
  await settle()
  document.querySelector<HTMLElement>('[data-usage-machine-trigger]')?.click()
  await settle()
}

function optionsFixture(
  view: UsageDetailsView,
  store: Partial<AppState>,
  interact: () => Promise<void> = settle
) {
  return defineFixture({
    width: 1024,
    store,
    render: () => <Harness follow={LOCAL_EXECUTION_HOST_ID} view={view} />,
    interact
  })
}

const MACHINES_LOCAL: Partial<AppState> = {
  runtimeEnvironments: MACHINES,
  usageMachine: null,
  usagePercentageDisplay: 'used'
}
const MACHINES_REMOTE: Partial<AppState> = { ...MACHINES_LOCAL, usageMachine: BUILD_BOX }

export const header = optionsFixture('ring', MACHINES_LOCAL)
export const menuOpen = optionsFixture('ring', MACHINES_LOCAL, openOptions)
export const switcherOpen = optionsFixture('ring', MACHINES_LOCAL, openSwitcher)
export const remotePickedTrend = optionsFixture('trend', MACHINES_REMOTE)
export const remotePickedPace = optionsFixture('pace', MACHINES_REMOTE)
