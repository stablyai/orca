import type { RegisterSshRequest } from '../../ssh/application/ssh-application-requests'
import type {
  SshConfigHostListArgs,
  SshRepoReadoption,
  SshTarget,
  SshTargetAddResult,
  SshTargetCreateInput,
  SshTargetUpdateInput
} from '../../../shared/remote-runtime/ssh/ssh-types'
import {
  listUserSshConfigHostSummaries,
  resolveUserSshConfigHost
} from '../../ssh/config/ssh-config-host-picker'
import {
  getManagedOrcadClaimEnvironmentIds,
  getManagedOrcadFenceEnvironmentId
} from '../../../shared/remote-runtime/ssh/managed-orcad-ssh-owner'
import { errorMessage } from '../../../shared/errors/error-message'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { readSavedRuntimeEnvironmentIds } from '../../runtime/environments/catalog/runtime-environment-saved-ids'
import { listPendingManagedOrcadMigrations } from '../../managed-server/lifecycle/orcad-managed-migration-status'
import { loadedManagedOrcadTunnels } from '../../managed-server/lifecycle/orcad-managed-loaded-state'
import { rotateSshProviderAuthority } from '../../ssh/connection/authority/ssh-provider-authority'
import {
  getSshTargetRegistryStore,
  setSshTargetMutations
} from '../../ssh/targets/ssh-target-registry'
import {
  allowsDirectSshRelay,
  isManagedOrcadSshTarget,
  isRuntimeOwnedSshTarget
} from '../../ssh/targets/ssh-target-runtime-ownership'
import { connectionManager } from '../../ssh/application/ssh-application-context'
import { sshDesktopHost } from '../../ssh/application/ssh-desktop-host'
import {
  runTargetLifecycle,
  targetLifecycleInFlight
} from '../../ssh/targets/ssh-target-lifecycle-queue'
import { fingerprintRuntimeSshTarget } from '../../ssh/runtime-access/runtime-ssh-target-fingerprint'
import { removeRegisteredSshTarget } from '../../ssh/application/ssh-session-teardown'
import { prepareSshProjectRemoval, type ConfirmedSshProjects } from './ssh-target-project-removal'
import {
  requestDesktopBrowserBridgeReconcile,
  setDesktopBrowserBridgeHostStopped
} from '../../runtime/desktop-browser-bridge/desktop-browser-bridge-reconcile'
import { serializeSshTargetConnectionSettings } from '#shared/remote-runtime/ssh/ssh-target-connection-settings'
import { isRemoteCliControlAllowed } from '../../../shared/remote-runtime/ssh/ssh-remote-cli-control'

// Add/import can re-adopt orphaned workspaces; report them so the renderer refreshes repo ownership.
function takeRepoReadoptions(): SshRepoReadoption[] {
  const store = getSshTargetRegistryStore()
  if (!store) {
    return []
  }
  const repoReadoptions = store.lastRepoReadoptions
  store.lastRepoReadoptions = []
  return publishRepoReadoptions(repoReadoptions)
}

function publishRepoReadoptions(repoReadoptions: SshRepoReadoption[]): SshRepoReadoption[] {
  if (repoReadoptions.length === 0) {
    return []
  }
  for (const targetId of new Set(
    repoReadoptions.flatMap(({ oldTargetId, newTargetId }) => [oldTargetId, newTargetId])
  )) {
    rotateSshProviderAuthority(targetId)
  }
  // Paired clients refetch repositories only on this event.
  sshDesktopHost().reposChanged()
  return repoReadoptions
}

// Generation, provisioning, fences and runtime ladder cache are main-owned; strip renderer claims.
function omitRendererSshTargetGeneration<
  T extends {
    generation?: unknown
    portPinned?: unknown
    pendingWorkspaceCleanup?: unknown
    orcadProvisioning?: unknown
    orcadFence?: unknown
    managedServerUnavailable?: unknown
    managedServerMoveOffered?: unknown
    managedServerLeaveBehind?: unknown
    managedServerUpdateFailure?: unknown
    managedServerRemoved?: unknown
    remoteRuntimeResolution?: unknown
  }
>(
  value: T
): Omit<
  T,
  | 'generation'
  | 'portPinned'
  | 'pendingWorkspaceCleanup'
  | 'orcadProvisioning'
  | 'orcadFence'
  | 'managedServerUnavailable'
  | 'managedServerMoveOffered'
  | 'managedServerLeaveBehind'
  | 'managedServerUpdateFailure'
  | 'managedServerRemoved'
  | 'remoteRuntimeResolution'
> {
  const {
    generation: _generation,
    portPinned: _portPinned,
    pendingWorkspaceCleanup: _pendingWorkspaceCleanup,
    orcadProvisioning: _orcadProvisioning,
    orcadFence: _orcadFence,
    managedServerUnavailable: _managedServerUnavailable,
    managedServerMoveOffered: _managedServerMoveOffered,
    managedServerLeaveBehind: _managedServerLeaveBehind,
    managedServerUpdateFailure: _managedServerUpdateFailure,
    managedServerRemoved: _managedServerRemoved,
    remoteRuntimeResolution: _remoteRuntimeResolution,
    ...rest
  } = value
  return rest
}

function assertNotRuntimeOwned(targetId: string, action: string): void {
  const target = getSshTargetRegistryStore()!.getTarget(targetId)
  if (target && isRuntimeOwnedSshTarget(target)) {
    throw new Error(`Managed runtime SSH targets cannot be ${action} from SSH settings.`)
  }
}

/** Removing a managed host would strand its server; Stop proves the exit, Forget skips a dead host.
 *  Caller holds the target lifecycle, so a running deploy has saved or released its claim. */
async function assertNotManagedServerHost(targetId: string): Promise<void> {
  const target = getSshTargetRegistryStore()!.getTarget(targetId)
  if (target && isManagedOrcadSshTarget(target) && !(await isAbandonedOrcadClaim(target))) {
    throw managedServerHostRemovalError()
  }
}

function managedServerHostRemovalError(): Error {
  return new Error(
    'Orca runs on this host. Use Stop… under Settings › Orca on your SSH hosts to stop it and remove it from the host first, or Forget… there if the host is gone.'
  )
}

/** A claim naming no saved server or pending move has no Stop or Forget left to free it. */
async function isAbandonedOrcadClaim(target: SshTarget): Promise<boolean> {
  const userDataPath = getAppEnvironment().getPath('userData')
  // An interrupted first setup has never written the registry.
  const savedIds = await readSavedRuntimeEnvironmentIds(userDataPath, { requireStoreFile: false })
  if (!savedIds || getManagedOrcadClaimEnvironmentIds(target).some((id) => savedIds.has(id))) {
    return false
  }
  try {
    return !listPendingManagedOrcadMigrations(userDataPath).some(
      (migration) => migration.sshTargetId === target.id
    )
  } catch {
    // An unreadable migration journal keeps the host fenced.
    return false
  }
}

function addSshTarget(input: SshTargetCreateInput): SshTargetAddResult {
  const target = getSshTargetRegistryStore()!.addTarget(omitRendererSshTargetGeneration(input))
  const repoReadoptions = takeRepoReadoptions()
  return { target, repoReadoptions }
}

function updateSshTarget(id: string, input: SshTargetUpdateInput): SshTarget | null {
  assertNotRuntimeOwned(id, 'edited')
  const before = getSshTargetRegistryStore()!.getTarget(id)
  const { expectedConnectionSettings, ...updates } = input
  if (
    expectedConnectionSettings !== undefined &&
    (!before || serializeSshTargetConnectionSettings(before) !== expectedConnectionSettings)
  ) {
    throw new Error('SSH connection changed; refresh and try again')
  }
  // The fence and generation are stripped, so a managed host keeps its server binding.
  const updated = getSshTargetRegistryStore()!.updateTarget(
    id,
    omitRendererSshTargetGeneration(updates)
  )
  // Revoke desktop-browser control immediately when permission is disabled.
  requestDesktopBrowserBridgeReconcile()
  if (isRemoteCliControlAllowed(updated)) {
    setDesktopBrowserBridgeHostStopped(id, false)
  }
  const environmentId = getManagedOrcadFenceEnvironmentId(updated ?? undefined)
  if (
    environmentId &&
    updated &&
    (!before || fingerprintRuntimeSshTarget(before) !== fingerprintRuntimeSshTarget(updated))
  ) {
    const redial = !allowsDirectSshRelay(updated)
    void runTargetLifecycle(id, async () => {
      await loadedManagedOrcadTunnels()?.close(environmentId)
      if (redial) {
        await connectionManager?.disconnect(id)
      }
    }).catch(() => undefined)
  }
  return updated
}

/** Refusals that hold before the removal queues; `removeSshTarget` and its preflight share them. */
function assertRemovalNotRefusedNow(id: string): void {
  assertNotRuntimeOwned(id, 'removed')
  const target = getSshTargetRegistryStore()!.getTarget(id)
  // Queueing would wait out a whole deploy; a claim still being worked on is not abandoned.
  if (target && isManagedOrcadSshTarget(target) && targetLifecycleInFlight.has(id)) {
    throw managedServerHostRemovalError()
  }
}

async function removeSshTarget(id: string): Promise<void> {
  await removeTargetWithCleanup(id)
}

async function removeTargetWithCleanup(
  id: string,
  selection?: ConfirmedSshProjects
): Promise<{ failedIds: string[]; removeError?: string; cleanupError?: string }> {
  assertRemovalNotRefusedNow(id)
  let projects: ReturnType<typeof prepareSshProjectRemoval> | undefined
  try {
    // A deploy queued ahead can claim a host that is direct right now.
    const failedIds = await removeRegisteredSshTarget(id, async () => {
      await assertNotManagedServerHost(id)
      if (selection || getSshTargetRegistryStore()?.getTarget(id)?.pendingWorkspaceCleanup) {
        projects = prepareSshProjectRemoval(id, selection)
        await projects.remove()
      }
      return projects?.remaining
    })
    requestDesktopBrowserBridgeReconcile()
    return { failedIds }
  } catch (error) {
    if (!projects || !selection) {
      throw error
    }
    // A target error cannot undo saved project deletions. The window must still retire their tabs.
    const failedIds = projects.remaining()
    return failedIds.length > 0
      ? { failedIds, cleanupError: errorMessage(error) }
      : { failedIds, removeError: errorMessage(error) }
  }
}

/**
 * Throws the refusal `removeSshTarget` would throw right now, changing nothing, so the renderer
 * can refuse before irreversible workspace cleanup. `removeSshTarget` still rechecks at delete.
 */
async function checkSshTargetRemoval(id: string): Promise<void> {
  // Removing a missing host is a no-op, but its workspaces must not be forgotten on its behalf.
  if (!getSshTargetRegistryStore()!.getTarget(id)) {
    throw new Error('This host was already removed.')
  }
  assertRemovalNotRefusedNow(id)
  await assertNotManagedServerHost(id)
}

export function registerSshTargetCrudHandlers(handle: RegisterSshRequest): void {
  // Apply identical mutation rules to paired RPC and local Settings.
  setSshTargetMutations({ add: addSshTarget, update: updateSshTarget, remove: removeSshTarget })

  handle('ssh:listTargets', () => {
    return getSshTargetRegistryStore()!.listTargets()
  })

  handle('ssh:listRemovedTargetLabels', () => {
    return getSshTargetRegistryStore()!.listRemovedTargetLabels()
  })

  handle('ssh:addTarget', (args: { target: SshTargetCreateInput }) => addSshTarget(args.target))

  handle('ssh:updateTarget', (args: { id: string; updates: SshTargetUpdateInput }) =>
    updateSshTarget(args.id, args.updates)
  )

  handle('ssh:removeTarget', (args: { id: string }) => removeSshTarget(args.id))

  handle('ssh:checkRemoveTarget', (args: { id: string }) => checkSshTargetRemoval(args.id))

  handle(
    'ssh:removeTargetWithProjects',
    async ({ id, ...selection }: { id: string } & ConfirmedSshProjects) => {
      return removeTargetWithCleanup(id, selection)
    }
  )

  handle('ssh:importConfig', async (args?: { reAdopt?: boolean }) => {
    const { targets, repoReadoptions } =
      await getSshTargetRegistryStore()!.importFromSshConfig(args)
    return { targets, repoReadoptions: publishRepoReadoptions(repoReadoptions) }
  })

  // Prefill the add-host form without importing targets; bulk sync belongs to Settings.
  handle('ssh:listConfigHosts', (args?: SshConfigHostListArgs) => {
    const store = getSshTargetRegistryStore()!
    // The import's own decision, read without waiting on ssh -G; until one exists the flags are alias-only.
    const snapshot = store.currentSshRouteSnapshot()
    if (args?.refresh === true || !snapshot) {
      void store.refreshSshRouteSnapshot().catch(() => {})
    }
    return listUserSshConfigHostSummaries(
      store.listTargets(),
      args?.query,
      store.listSuppressedSshConfigAliases(),
      {
        refresh: args?.refresh === true,
        routeDuplicateAliases: new Set(snapshot?.duplicateOf.keys() ?? [])
      }
    )
  })

  handle('ssh:resolveConfigHost', (args: { alias: string }) => {
    return resolveUserSshConfigHost(args.alias)
  })
}
