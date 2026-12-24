import { isRecipeVmRuntimeEnvironment } from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-environment-sleep'
import {
  hasRelayedChatIcons,
  hasWithdrawnChatIcons,
  withoutRelayedChatIcons,
  withdrawRelayedChatIcons,
  type ServerWorktreeRows
} from './mobile-relay-host-rows-reads'
import type { RelayHostRowsAnnouncer, RelayRowsWatch } from './mobile-relay-host-rows-announcer'
import { newerServerRows } from './on-demand-server-worktree-rows'
import { relayHostFence } from './mobile-relay-host-descriptions'
import type { RecipeEnvironmentDescription } from '../../../shared/remote-runtime/ephemeral-vm-recipes/recipe-host-removal'
import type {
  MobileRelayHostWorktreesResult,
  MobileRelayServerWorktreeRow
} from '../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'
import {
  getPairedDeviceIdsByEnvironment,
  isWorkspaceOwnedBySomeoneElse
} from '../../../shared/workspace-view/workspace-creator-visibility'
import { worktreeIdentityKey } from '../../../shared/worktree/id'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { getWorkspaceSessionTabActivityIds } from '../../../shared/workspace-session/workspace-session-tab-activity'
import {
  isPendingVmCheckout,
  type PendingVmCheckoutIndex
} from '../../../shared/remote-runtime/ephemeral-vm-store/pending-vm-checkouts'
import type { RuntimeEnvironmentStatus } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import { coarsenRelayedWorktreePsRows } from '../rpc/workspace-client-views/worktree-ps-coarse-activity'
import {
  resolveRelayedWorktreesForPhone,
  type MobileRelayAsleepRuntimesLookup
} from './asleep-recipe-worktree-rows'
import type { MobileDesktopRelayHostListing } from './mobile-desktop-relay-hosts'

/** Only this desktop knows which workspaces live on VMs it created; the server's rows can't say. */
function stampRecipeEnvironment(
  row: MobileRelayServerWorktreeRow,
  environment: RecipeEnvironmentDescription | undefined
): MobileRelayServerWorktreeRow {
  if (environment) {
    return { ...row, recipeEnvironment: environment }
  }
  // Only this desktop may say a row's VM is its own; drop the field if the server sent one.
  if ('recipeEnvironment' in row) {
    const { recipeEnvironment: _serverClaim, ...rest } = row
    return { ...rest, hostId: row.hostId }
  }
  return row
}

/** Stamp desktop-only knowledge: mark other-client rows without dropping them, and include browser/chat activity. */
function stampDesktopSidebarView(
  row: MobileRelayServerWorktreeRow,
  otherClient: boolean,
  active: boolean
): MobileRelayServerWorktreeRow {
  if (!otherClient && !active) {
    return row
  }
  return {
    ...row,
    ...(otherClient ? { desktopOtherClient: true } : {}),
    ...(active ? { hasHostSidebarActivity: true } : {})
  }
}

type Stamped = {
  otherClient: boolean
  active: boolean
  environment: RecipeEnvironmentDescription | undefined
  row: MobileRelayServerWorktreeRow
}

// Keyed by the cached source row, so it lives only as long as the desktop holds that row.
const lastStamped = new WeakMap<MobileRelayServerWorktreeRow, Stamped>()

/**
 * Stamps one read's rows with the desktop's own knowledge. An unchanged row whose desktop inputs are
 * unchanged gets its last stamped object back, so identity-keyed hashing downstream skips it.
 */
export function relayRowStamper(
  environmentId: string,
  desktopDeviceIds: ReadonlyMap<string, string>,
  sessionActivity: ReadonlySet<string>,
  recipeEnvironments: ReadonlyMap<string, RecipeEnvironmentDescription> | undefined
): (row: MobileRelayServerWorktreeRow) => MobileRelayServerWorktreeRow {
  return (row) => {
    const id = typeof row.worktreeId === 'string' ? row.worktreeId : undefined
    const otherClient = isWorkspaceOwnedBySomeoneElse(
      { creatorProvenance: row.creatorProvenance, runtimeOwnerEnvironmentId: environmentId },
      desktopDeviceIds
    )
    const active = id !== undefined && sessionActivity.has(worktreeIdentityKey(id))
    const environment = id !== undefined ? recipeEnvironments?.get(id) : undefined
    const last = lastStamped.get(row)
    // Recipe lookups may build new descriptions per read, so they compare by value.
    if (
      last?.otherClient === otherClient &&
      last.active === active &&
      last.environment?.name === environment?.name &&
      last.environment?.destroys === environment?.destroys
    ) {
      return last.row
    }
    const stamped = stampRecipeEnvironment(
      stampDesktopSidebarView(row, otherClient, active),
      environment
    )
    lastStamped.set(row, { otherClient, active, environment, row: stamped })
    return stamped
  }
}

export type MobileRelayRecipeEnvironmentLookup = (
  hostId: string
) =>
  | ReadonlyMap<string, RecipeEnvironmentDescription>
  | Promise<ReadonlyMap<string, RecipeEnvironmentDescription>>

// A VM lookup can recover without a server row change. Each watch owns its last failed lookup.
const failedSleepChecks = new WeakMap<RelayRowsWatch, { fence: string }>()

/** Resolve live or asleep phone rows and stamp desktop-only metadata onto them. */
export async function finalizeRelayedWorktreesResult(
  deps: {
    serverRows: ServerWorktreeRows
    getWorkspaceSession: (hostId: ExecutionHostId) => WorkspaceSessionState | null
    asleepRuntimesFor?: MobileRelayAsleepRuntimesLookup
    repoNameFor?: (repoId: string) => string | undefined
    recipeEnvironmentsFor?: MobileRelayRecipeEnvironmentLookup
    pendingVmCheckouts?: () => PendingVmCheckoutIndex
  },
  args: {
    environment: MobileDesktopRelayHostListing
    rowsAnnouncer?: RelayHostRowsAnnouncer | null
    hostId: ExecutionHostId
    cached: readonly MobileRelayServerWorktreeRow[] | null
    tooLarge: boolean
    availableCheckedAt: number | null
    coarseActivity: boolean
    statusByEnvironmentId: ReadonlyMap<string, RuntimeEnvironmentStatus>
  }
): Promise<MobileRelayHostWorktreesResult> {
  const { environment, hostId, cached, tooLarge, availableCheckedAt } = args
  const recipe = isRecipeVmRuntimeEnvironment(environment)
  const contact = cached && deps.serverRows.reads?.contactSignal(environment.id)
  const watch = args.rowsAnnouncer?.watchFor(environment.id, 'held')
  const fence = watch && relayHostFence(environment)
  const previous = recipe && watch && failedSleepChecks.get(watch)
  const asleepRuntimes = await Promise.resolve()
    .then(() => deps.asleepRuntimesFor?.(environment))
    .catch(() => undefined)
  const failure = watch && failedSleepChecks.get(watch)
  const stale = failure && failure.fence === fence && failure !== previous
  const rows =
    cached && recipe && (!asleepRuntimes || stale) ? withoutRelayedChatIcons(cached) : cached
  if (
    watch &&
    !asleepRuntimes &&
    rows !== cached &&
    fence === relayHostFence(watch.host.identity)
  ) {
    failedSleepChecks.set(watch, { fence })
  }
  const resolved = resolveRelayedWorktreesForPhone(rows, environment.id, asleepRuntimes ?? [], {
    tooLarge,
    availableCheckedAt,
    repoNameFor: deps.repoNameFor
  })
  if (!resolved.worktrees?.length) {
    return resolved.tooLarge
      ? { worktrees: null, tooLarge: true }
      : { worktrees: resolved.worktrees ? [] : null }
  }
  const recipeEnvironments = await Promise.resolve()
    .then(() => deps.recipeEnvironmentsFor?.(hostId))
    .catch(() => undefined)
  // Skip session tab stamps while asleep so a kept tab cannot re-mark sleeping rows active.
  const sessionActivity = resolved.asleep
    ? new Set<string>()
    : new Set(
        [...getWorkspaceSessionTabActivityIds(deps.getWorkspaceSession(hostId))].map(
          worktreeIdentityKey
        )
      )
  const pending = deps.pendingVmCheckouts?.()
  let current = resolved.worktrees
  if (contact?.aborted) {
    // A fetch can replace the rows while this phone waits, before or after contact returns.
    const latest = fence && newerServerRows(deps.serverRows, environment.id, fence)
    const restored = latest && deps.serverRows.rowsInContact?.(environment.id, latest)
    current = restored
      ? withoutRelayedChatIcons(current)
      : withdrawRelayedChatIcons(current, latest || current)
    if (
      restored &&
      current !== resolved.worktrees &&
      watch &&
      fence === relayHostFence(watch.host.identity) &&
      args.rowsAnnouncer?.watchFor(environment.id, 'held') === watch &&
      hasRelayedChatIcons(latest)
    ) {
      args.rowsAnnouncer.iconsChanged(watch.host)
    }
  } else if (hasWithdrawnChatIcons(cached)) {
    current = withoutRelayedChatIcons(current)
  }
  const listed = current.filter(
    (row) => row.removing !== true && !(pending && isPendingVmCheckout(pending, row))
  )
  if (
    watch &&
    previous &&
    previous.fence === fence &&
    failedSleepChecks.get(watch) === previous &&
    fence === relayHostFence(watch.host.identity) &&
    args.rowsAnnouncer?.watchFor(environment.id, 'live') === watch &&
    hasRelayedChatIcons(listed)
  ) {
    failedSleepChecks.delete(watch)
    args.rowsAnnouncer.iconsChanged(watch.host)
  }
  const deviceIds = getPairedDeviceIdsByEnvironment([environment], args.statusByEnvironmentId)
  return {
    worktrees: (args.coarseActivity ? coarsenRelayedWorktreePsRows(listed) : listed).map(
      relayRowStamper(environment.id, deviceIds, sessionActivity, recipeEnvironments)
    ),
    ...(resolved.tooLarge ? { tooLarge: true as const } : {})
  }
}
