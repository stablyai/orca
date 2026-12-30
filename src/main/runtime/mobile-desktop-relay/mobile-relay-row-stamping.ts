import { isEphemeralVmRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import {
  hasRelayedChatIcons,
  hasWithdrawnChatIcons,
  projectRelayedChatIcons,
  relayedChatRows,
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
import type { FetchedServerWorktreeRows } from './server-worktree-fetch'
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
    ...(active ? { hasHostSidebarActivity: true, idleCompanion: undefined } : {})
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

// One contact spans both activity modes and readers joining or leaving the watch.
const failedSleepChecks = new WeakMap<RelayRowsWatch | AbortSignal, { fence: string }>()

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
    cached: FetchedServerWorktreeRows | null
    available: boolean
    tooLarge: boolean
    availableCheckedAt: number | null
    coarseActivity: boolean
    statusByEnvironmentId: ReadonlyMap<string, RuntimeEnvironmentStatus>
  }
): Promise<MobileRelayHostWorktreesResult> {
  const { environment, hostId, cached, tooLarge, availableCheckedAt } = args
  const held = relayedChatRows(cached?.rows ?? null, args.available)
  const recipe = isEphemeralVmRuntimeEnvironment(environment)
  const contact = held && deps.serverRows.reads?.contactSignal(environment.id)
  const watch = args.rowsAnnouncer?.watchFor(environment.id, 'held')
  const fence = relayHostFence(environment)
  const owner = recipe && held && (contact ?? watch)
  const pendingRecovery = watch && failedSleepChecks.get(watch)
  const previous = owner ? failedSleepChecks.get(owner) : undefined
  const asleepRuntimes = await Promise.resolve()
    .then(() => deps.asleepRuntimesFor?.(environment))
    .catch(() => undefined)
  const rows = held && recipe && !asleepRuntimes ? projectRelayedChatIcons(held) : held
  if (owner && !asleepRuntimes && (!watch || fence === relayHostFence(watch.host.identity))) {
    failedSleepChecks.set(owner, { fence })
  }
  const resolved = resolveRelayedWorktreesForPhone(rows, environment.id, asleepRuntimes ?? [], {
    tooLarge,
    availableCheckedAt,
    repoNameFor: deps.repoNameFor
  })
  const source =
    args.coarseActivity && !resolved.asleep && cached?.runtimeId
      ? { relayRuntimeId: cached.runtimeId }
      : {}
  if (!resolved.worktrees?.length) {
    return resolved.tooLarge
      ? { worktrees: null, tooLarge: true }
      : { worktrees: resolved.worktrees ? [] : null, ...source }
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
  const sameWatch = watch && fence === relayHostFence(watch.host.identity)
  const listed = reconcileIcons(resolved.worktrees).filter(
    (row) => row.removing !== true && !(pending && isPendingVmCheckout(pending, row))
  )
  if (
    sameWatch &&
    pendingRecovery?.fence === fence &&
    failedSleepChecks.get(watch) === pendingRecovery &&
    args.rowsAnnouncer?.watchFor(environment.id, 'live') === watch &&
    hasRelayedChatIcons(listed)
  ) {
    failedSleepChecks.delete(watch)
    args.rowsAnnouncer.iconNotice(watch.host)
  }
  const deviceIds = getPairedDeviceIdsByEnvironment([environment], args.statusByEnvironmentId)
  return {
    worktrees: (args.coarseActivity ? coarsenRelayedWorktreePsRows(listed) : listed).map(
      relayRowStamper(environment.id, deviceIds, sessionActivity, recipeEnvironments)
    ),
    ...source,
    ...(resolved.tooLarge ? { tooLarge: true as const } : {})
  }

  function reconcileIcons(current: NonNullable<typeof resolved.worktrees>) {
    // A refresh can replace or evict both slots while this phone waits for VM metadata.
    const latest = newerServerRows(deps.serverRows, environment.id, fence)?.rows ?? null
    const failure = owner && failedSleepChecks.get(owner)
    const stale = failure && failure.fence === fence && failure !== previous
    const confirmed = latest && deps.serverRows.rowsInContact?.(environment.id, latest)
    if (contact?.aborted) {
      current = confirmed
        ? projectRelayedChatIcons(current)
        : withdrawRelayedChatIcons(current, latest || current)
      if (
        confirmed &&
        current !== resolved.worktrees &&
        sameWatch &&
        args.rowsAnnouncer?.watchFor(environment.id, 'held') === watch &&
        hasRelayedChatIcons(latest)
      ) {
        args.rowsAnnouncer.iconNotice(watch.host)
      }
    } else if (!latest || confirmed === false || stale || hasWithdrawnChatIcons(held, latest)) {
      current = projectRelayedChatIcons(current)
    } else if (current === held && latest !== held) {
      // A later read can change icons across slots, but its activity precision can differ.
      current = projectRelayedChatIcons(current, latest)
    }
    if (stale && sameWatch && (rows !== held || current !== resolved.worktrees)) {
      failedSleepChecks.set(watch, failure)
    }
    return current
  }
}
