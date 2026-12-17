import { isWebClientLocation } from '../../../app-shell/platform/web-client-location'
import {
  visibleAccountHostId,
  type VisibleAccountSurfaceState
} from '../../../lib/workspace/ownership/visible-account-surface'
import { callRuntimeRpc } from '../../../runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '../../../runtime/rpc/calls/runtime-rpc-result'
import { runtimeRpcTargetForAuthorityKey } from '../../../runtime/rpc/targets/runtime-client-target'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  isWslHostRuntimeEnvironment,
  type PublicKnownRuntimeEnvironment
} from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  isRuntimeHostContactRevoked,
  type RuntimeEnvironmentStatus
} from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import {
  HEADLESS_RUNTIME_WINDOW_ID,
  type RuntimeStatus
} from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'

const REMOTE_ANTIGRAVITY_SYNC_TIMEOUT_MS = 15_000

// Status bar items present since #54408 (excluding newer additions like copilot/deepseek) for hosts
// with an uninitialized or downgraded statusBarItems list whose strict schema drops unknown items.
const BASELINE_ITEMS_WITHOUT_ANTIGRAVITY: readonly StatusBarItem[] = [
  'claude',
  'codex',
  'opencode-go',
  'kimi',
  'minimax',
  'grok',
  'cursor',
  'zcode',
  'muse',
  'ssh',
  'resource-usage',
  'ports',
  'git-blame'
]
const BASELINE_STATUS_BAR_ITEM_SET: ReadonlySet<string> = new Set([
  ...BASELINE_ITEMS_WITHOUT_ANTIGRAVITY,
  'antigravity'
])

type RemoteAntigravitySyncTarget = {
  environmentId: string
  expectedEnvironmentPairingRevision?: number
  expectedEnvironmentRuntimeId?: string
}

type PendingSyncJob = RemoteAntigravitySyncTarget & { enabled: boolean }

export type RemoteAntigravitySyncState = Omit<
  Partial<VisibleAccountSurfaceState>,
  'runtimeEnvironments'
> & {
  runtimeEnvironments?: readonly PublicKnownRuntimeEnvironment[]
  runtimeStatusByEnvironmentId?: ReadonlyMap<string, RuntimeEnvironmentStatus>
}

const pendingByEnvironment = new Map<string, PendingSyncJob>()
const inFlight = new Set<string>()

function patchAntigravityStatusBarItem(currentItems: unknown, enabled: boolean): string[] | null {
  if (Array.isArray(currentItems)) {
    const items = currentItems.filter((item): item is string => typeof item === 'string')
    const hasAntigravity = items.includes('antigravity')
    if (enabled) {
      return hasAntigravity ? null : [...items, 'antigravity']
    }
    return hasAntigravity ? items.filter((item) => item !== 'antigravity') : null
  }
  // Omitted statusBarItems already defaults to DEFAULT_STATUS_BAR_ITEMS (which includes 'antigravity').
  return enabled ? null : [...BASELINE_ITEMS_WITHOUT_ANTIGRAVITY]
}

/**
 * Only headless servers without a desktop UI (`orcad` or blocked headless `orca serve`) qualify;
 * Electron `orca serve` with an openable desktop window keeps its own desktop opt-out (#54524).
 */
function isHeadlessRemoteHost(status: RuntimeStatus | null): boolean {
  if (status === null) {
    return false
  }
  if (status.desktopWindowStatus !== undefined) {
    return status.desktopWindowStatus === 'blocked'
  }
  return status.authoritativeWindowId === HEADLESS_RUNTIME_WINDOW_ID
}

function buildTarget(
  environment: PublicKnownRuntimeEnvironment,
  statusEntry: RuntimeEnvironmentStatus | undefined
): RemoteAntigravitySyncTarget {
  const expectedEnvironmentPairingRevision =
    environment.pairingRevision ?? statusEntry?.snapshot?.pairingRevision
  const expectedEnvironmentRuntimeId =
    statusEntry?.status?.runtimeId ?? environment.runtimeId ?? undefined
  return {
    environmentId: environment.id,
    ...(expectedEnvironmentPairingRevision !== undefined
      ? { expectedEnvironmentPairingRevision }
      : {}),
    ...(expectedEnvironmentRuntimeId ? { expectedEnvironmentRuntimeId } : {})
  }
}

function sameSyncTargetIdentity(
  a: RemoteAntigravitySyncTarget,
  b: RemoteAntigravitySyncTarget
): boolean {
  return (
    a.environmentId === b.environmentId &&
    a.expectedEnvironmentPairingRevision === b.expectedEnvironmentPairingRevision &&
    a.expectedEnvironmentRuntimeId === b.expectedEnvironmentRuntimeId
  )
}

function focusedRemoteEnvironmentId(state: RemoteAntigravitySyncState): string | null {
  const hostId = visibleAccountHostId({
    ...state,
    activeView: state.activeView ?? 'terminal',
    activePendingCreationId: state.activePendingCreationId ?? null,
    pendingWorktreeCreations: state.pendingWorktreeCreations ?? {}
  })
  if (!hostId) {
    return null
  }
  const target = runtimeRpcTargetForAuthorityKey(hostId)
  return target?.kind === 'environment' ? target.environmentId : null
}

function selectRemoteAntigravitySyncTargets(
  state: RemoteAntigravitySyncState
): RemoteAntigravitySyncTarget[] {
  const environments = state.runtimeEnvironments ?? []
  const statusByEnv = state.runtimeStatusByEnvironmentId
  if (isWebClientLocation()) {
    // Paired web directly owns the connected host's UI; reconcile host-derived statusBarItems and
    // legacy antigravityUsageEnabled in case web-ui-api's full-list ui.set was rejected by an older host.
    const activeEnvironment = environments.find(
      (env) =>
        !isWslHostRuntimeEnvironment(env) && !isRuntimeHostContactRevoked(statusByEnv?.get(env.id))
    )
    return activeEnvironment
      ? [buildTarget(activeEnvironment, statusByEnv?.get(activeEnvironment.id))]
      : []
  }

  // Desktop only syncs to the single focused connected headless remote host (never broadcasting
  // to other headless hosts, never WSL hosts, and never paired desktop hosts per #54524).
  const focusedEnvironmentId = focusedRemoteEnvironmentId(state)
  if (!focusedEnvironmentId) {
    return []
  }
  const environment = environments.find((env) => env.id === focusedEnvironmentId)
  if (!environment || isWslHostRuntimeEnvironment(environment)) {
    return []
  }
  const statusEntry = statusByEnv?.get(environment.id)
  if (isRuntimeHostContactRevoked(statusEntry)) {
    return []
  }
  return isHeadlessRemoteHost(statusEntry?.status ?? null)
    ? [buildTarget(environment, statusEntry)]
    : []
}

function responseAppliedAntigravity(
  response: { ui?: { statusBarItems?: unknown } } | undefined,
  enabled: boolean
): boolean {
  const returned = response?.ui?.statusBarItems
  if (!Array.isArray(returned)) {
    return true
  }
  return returned.includes('antigravity') === enabled
}

async function syncAntigravityUsageOnHost(job: PendingSyncJob): Promise<void> {
  const target: RuntimeClientTarget = { kind: 'environment', environmentId: job.environmentId }
  const rpcOptions = {
    timeoutMs: REMOTE_ANTIGRAVITY_SYNC_TIMEOUT_MS,
    wake: false,
    reuseRecentCompatibilityFailure: true,
    ...(job.expectedEnvironmentPairingRevision !== undefined
      ? { expectedEnvironmentPairingRevision: job.expectedEnvironmentPairingRevision }
      : {}),
    ...(job.expectedEnvironmentRuntimeId
      ? { expectedEnvironmentRuntimeId: job.expectedEnvironmentRuntimeId }
      : {})
  }

  const result = await callRuntimeRpc<{
    ui?: { statusBarItems?: unknown }
  }>(target, 'ui.get', undefined, rpcOptions)
  const currentItems = result?.ui?.statusBarItems
  const nextItems = patchAntigravityStatusBarItem(currentItems, job.enabled)

  // #54408 retired settings.antigravityUsageEnabled and added _antigravityStatusBarDefaultRestored
  // in the same commit. Always writing that flag probes the running host's actual schema (even if
  // a rolled-back v1.4.287 profile still echoes it on ui.get) and prevents a fresh post-#54408
  // profile from undoing OFF on restart.
  try {
    const writeResponse = await callRuntimeRpc<{ ui?: { statusBarItems?: unknown } }>(
      target,
      'ui.set',
      {
        ...(nextItems !== null ? { statusBarItems: nextItems } : {}),
        _antigravityStatusBarDefaultRestored: true
      },
      rpcOptions
    )
    // A downgraded #54524 host whose saved list contains newer items (e.g. copilot/deepseek) drops
    // statusBarItems under tolerateUnknownValues and echoes the unchanged list; retry with baseline items.
    if (nextItems !== null && !responseAppliedAntigravity(writeResponse, job.enabled)) {
      const baselineItems = nextItems.filter((item) => BASELINE_STATUS_BAR_ITEM_SET.has(item))
      await callRuntimeRpc(
        target,
        'ui.set',
        { statusBarItems: baselineItems, _antigravityStatusBarDefaultRestored: true },
        rpcOptions
      )
    }
    return
  } catch (error) {
    if (!(error instanceof RuntimeRpcCallError && error.code === 'invalid_argument')) {
      throw error
    }
  }

  // Pre-#54408 host (e.g. v1.4.287): turning OFF clears legacy antigravityUsageEnabled, while
  // turning ON never enables legacy polling without the v1.4.287 disclaimer confirmation.
  const legacyTasks: Promise<unknown>[] = []
  if (nextItems !== null && Array.isArray(currentItems)) {
    legacyTasks.push(
      callRuntimeRpc(target, 'ui.set', { statusBarItems: nextItems }, rpcOptions).catch(
        (uiError) => {
          console.warn(
            `[antigravity] Failed to update legacy statusBarItems on runtime ${job.environmentId}:`,
            uiError
          )
        }
      )
    )
  }
  if (!job.enabled) {
    legacyTasks.push(
      callRuntimeRpc(target, 'settings.update', { antigravityUsageEnabled: false }, rpcOptions)
    )
  }
  await Promise.all(legacyTasks)
}

async function drainEnvironment(environmentId: string): Promise<void> {
  inFlight.add(environmentId)
  try {
    while (true) {
      const job = pendingByEnvironment.get(environmentId)
      if (!job) {
        break
      }
      pendingByEnvironment.delete(environmentId)
      try {
        await syncAntigravityUsageOnHost(job)
      } catch (error) {
        console.warn(
          `[antigravity] Failed to sync usage toggle to runtime ${environmentId}:`,
          error
        )
      }
    }
  } finally {
    inFlight.delete(environmentId)
  }
}

function enqueueSyncTargets(
  targets: readonly RemoteAntigravitySyncTarget[],
  enabled: boolean
): Promise<void> {
  const drains: Promise<void>[] = []
  for (const target of targets) {
    pendingByEnvironment.set(target.environmentId, { ...target, enabled })
    if (!inFlight.has(target.environmentId)) {
      drains.push(drainEnvironment(target.environmentId))
    }
  }
  return Promise.all(drains).then(() => undefined)
}

/** True when both states would sync an Antigravity toggle to the same remote hosts (or to none). */
export function hasSameRemoteAntigravitySyncTargets(
  before: RemoteAntigravitySyncState,
  after: RemoteAntigravitySyncState
): boolean {
  const beforeTargets = selectRemoteAntigravitySyncTargets(before)
  const afterTargets = selectRemoteAntigravitySyncTargets(after)
  return (
    beforeTargets.length === afterTargets.length &&
    beforeTargets.every((target, index) => sameSyncTargetIdentity(target, afterTargets[index]))
  )
}

/**
 * Sync an explicit Antigravity status-bar toggle to the focused headless remote host (or the
 * active host on paired web) without clobbering other hosts' opt-outs or other status-bar items.
 */
export function syncRemoteAntigravityUsageToggle(
  state: RemoteAntigravitySyncState,
  enabled: boolean
): Promise<void> {
  return enqueueSyncTargets(selectRemoteAntigravitySyncTargets(state), enabled)
}

/** Coordinates local ui.set persistence with remote Antigravity sync (waiting for web-ui-api on paired web).
 *  `clickedState` is the store when the user toggled, so a host switch before this runs can't retarget it. */
export function scheduleRemoteAntigravityUsageToggleSync(
  getState: () => RemoteAntigravitySyncState & { statusBarItems?: readonly StatusBarItem[] },
  persisted: Promise<unknown>,
  enabled: boolean,
  clickedState: RemoteAntigravitySyncState = getState()
): Promise<void> {
  const clickedTargets = selectRemoteAntigravitySyncTargets(clickedState)
  if (clickedTargets.length === 0) {
    return Promise.resolve()
  }
  if (isWebClientLocation()) {
    return persisted.then(() => {
      const latest = getState()
      const currentTargets = selectRemoteAntigravitySyncTargets(latest)
      // Drop the follow-up if the browser switched or re-paired to another host while ui.set was in flight.
      const stillMatched = clickedTargets.filter((clicked) =>
        currentTargets.some((current) => sameSyncTargetIdentity(clicked, current))
      )
      if (stillMatched.length === 0) {
        return
      }
      const currentEnabled = latest.statusBarItems?.includes('antigravity') ?? enabled
      return enqueueSyncTargets(stillMatched, currentEnabled)
    })
  }
  return enqueueSyncTargets(clickedTargets, enabled)
}
