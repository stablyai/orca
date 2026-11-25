import { resolveEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  getOrcadSshDeployment,
  type KnownRuntimeEnvironment
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { classifyRuntimeEnvironmentHost } from '../../../../shared/remote-runtime/host-catalog/runtime-environment-host-kind'
import type {
  SshManagedServerStatus,
  SshManagedServerUpdateNote,
  SshTarget
} from '../../../../shared/remote-runtime/ssh/ssh-types'
import { managedServerUpdateDeps } from '../../../ssh/host-server/managed-server-update-deps'
import {
  ensureOrcadManagedTunnel,
  rebuildOrcadManagedTunnel
} from '../../../managed-server/lifecycle/orcad-managed-tunnel'
import { verifyOrcadManagedServing } from '../../../managed-server/lifecycle/orcad-managed-serving-verify'
import {
  getManagedOrcadCrashLoopBrake,
  OrcadCrashLoopError
} from '../../../managed-server/lifecycle/orcad-managed-crash-loop'
import {
  MANAGED_ORCAD_NOT_ACTIVATED_DETAIL,
  setManagedOrcadStartListener,
  type OrcadManagedServing
} from '../../../managed-server/lifecycle/orcad-managed-serving'
import {
  redeployStoppedManagedOrcad,
  updateManagedOrcadOnRestore
} from '../../../managed-server/lifecycle/orcad-managed-update-on-restore'
import {
  getSshHostServerStatus,
  setSshHostServerStatus
} from '../../../ssh/host-server/ssh-host-server-status'
import { getSshTargetRegistryStore } from '../../../ssh/targets/ssh-target-registry'
import { connectionManager } from '../../ssh/ssh-ipc-context'
import {
  getWslHostPhoneGate,
  getWslHostService
} from '../../../wsl/host-lifecycle/wsl-host-service-instance'
import { assertWslHostReachable } from '../../../wsl/host-lifecycle/wsl-host-gate'
import { isWslHostIdleStopped } from '../../../wsl/host-lifecycle/wsl-host-idle-stop'
import {
  type PhoneWake,
  wslHostPhoneRefusal
} from '../../../wsl/host-lifecycle/wsl-host-phone-reach'
import { broadcastSshState } from '../../ssh/ssh-renderer-broadcast'
import { restoreManagedHostPortForwards } from '../../ssh/ssh-managed-port-forward-restore'
import { recipeVmWakeIntentFor } from '../../../../shared/remote-runtime/recipe-vm-wake'
import { prepareRecipeVm } from './runtime-environment-recipe-vm-wake'
import {
  RECIPE_VM_IN_FLIGHT_WAKE_HOLD_MS,
  awaitRecipeVmInFlightWake
} from './runtime-environment-recipe-vm-wake-hold'

/** `wslStart: 'never'` serves a WSL host only while it runs: a paired phone never boots a distro.
 *  `recipeVmHoldMs` bounds how long an open of a sleeping recipe VM workspace is held.
 *  `background`: a poll, no use of an idle host. `wake`: the user's call, which may boot a WSL
 *  host Orca stopped idle (nothing else does). */
export type ManagedRuntimeCallPreparation = {
  wslStart?: 'never'
  recipeVmHoldMs?: number
  background?: boolean
  wake?: boolean
}

export async function resolveManagedRuntimeEnvironment(
  userDataPath: string,
  selector: string,
  preparation?: ManagedRuntimeCallPreparation,
  /** The request that needs the server: only one that opens a workspace wakes a sleeping recipe VM. */
  method?: string,
  signal?: AbortSignal
): Promise<Awaited<ReturnType<typeof resolveEnvironment>>> {
  return (await prepareManagedRuntimeRequest(userDataPath, selector, preparation, method, signal))
    .environment
}

/**
 * A stream (tabs, statuses) opened while the VM is already waking waits for that wake, as a call
 * does, instead of being refused and left to the renderer's backoff (which can outlast the wake
 * and leave the woken pane dead). Bounded by the in-flight hold, not the setup timeout: a stream
 * is long-lived and starts once the server answers.
 */
export async function resolveSubscribedRuntimeEnvironment(
  userDataPath: string,
  selector: string,
  preparation: ManagedRuntimeCallPreparation | undefined,
  method: string,
  signal?: AbortSignal
): Promise<Awaited<ReturnType<typeof resolveEnvironment>>> {
  if (recipeVmWakeIntentFor(method) === 'none') {
    await awaitRecipeVmInFlightWake(
      userDataPath,
      await resolveEnvironment(userDataPath, selector),
      Math.min(RECIPE_VM_IN_FLIGHT_WAKE_HOLD_MS, preparation?.recipeVmHoldMs ?? Infinity),
      signal
    )
  }
  return resolveManagedRuntimeEnvironment(userDataPath, selector, preparation, method, signal)
}

/** The server prepared for a request, with the record from before preparation. */
export async function prepareManagedRuntimeRequest(
  userDataPath: string,
  selector: string,
  preparation?: ManagedRuntimeCallPreparation,
  method?: string,
  signal?: AbortSignal
): Promise<PreparedManagedRuntimeRequest> {
  const environment = await resolveEnvironment(userDataPath, selector)
  // Enforce the WSL gate for calls, subscriptions and status probes.
  assertWslHostReachable(environment)
  const vm = await prepareRecipeVm(
    userDataPath,
    environment,
    method ? recipeVmWakeIntentFor(method) : 'none',
    preparation?.recipeVmHoldMs,
    signal
  )
  const host = classifyRuntimeEnvironmentHost(environment)
  switch (host.kind) {
    case 'wsl':
      await prepareWslHostForCall(
        environment,
        preparation,
        // No method (a grant resync) is nobody asking, so it never wakes.
        method === undefined ? 'never' : method === 'status.get' ? 'status' : 'call'
      )
      break
    case 'network':
    case 'ssh':
      await prepareNetworkServerForCall(userDataPath, environment)
      break
  }
  const prepared = await resolveEnvironment(userDataPath, environment.id)
  return {
    environment: prepared,
    before: environment,
    wokenPairingRevision: vm.wokenPairingRevision
  }
}

type PreparedManagedRuntimeRequest = {
  environment: KnownRuntimeEnvironment
  /** The record before preparation, and, when a recipe VM wake this request waited for re-paired
   *  the server, the pairing revision that wake made. */
  before: KnownRuntimeEnvironment
  wokenPairingRevision: number | null
}

/** Check-only: a WSL host is held to the preparation; every other server is left untouched. */
export async function requireWslHostWithoutStart(
  userDataPath: string,
  selector: string,
  preparation: ManagedRuntimeCallPreparation
): Promise<void> {
  const environment = await resolveEnvironment(userDataPath, selector)
  if (classifyRuntimeEnvironmentHost(environment).kind === 'wsl') {
    assertWslHostReachable(environment)
    await prepareWslHostForCall(environment, preparation)
  }
}

/** A user's status read (the compatibility probe ahead of their call) wakes an idle-stopped host. */
export async function wakeIdleStoppedWslHost(environmentId: string): Promise<void> {
  if (isWslHostIdleStopped(environmentId)) {
    await getWslHostService()?.ensureForRuntimeCall(environmentId, () => true, true)
  }
}

async function prepareWslHostForCall(
  environment: KnownRuntimeEnvironment,
  preparation: ManagedRuntimeCallPreparation | undefined,
  /** What a phone's request may do to an idle-stopped host; a status read wakes only rarely. */
  phoneWake: PhoneWake = 'never'
): Promise<void> {
  if (preparation?.wslStart === 'never') {
    const gate = getWslHostPhoneGate()
    if (!gate) {
      const distro =
        environment.orcadDeployment?.kind === 'wsl' ? environment.orcadDeployment.distro : null
      throw wslHostPhoneRefusal('unavailable', distro ?? environment.id)
    }
    await gate.requireRunningWithoutStart(environment.id, phoneWake)
    return
  }
  // Reached over the wsl.exe bridge; connects only when an open project or terminal needs it.
  await getWslHostService()?.ensureForRuntimeCall(
    environment.id,
    undefined,
    preparation?.wake === true,
    preparation?.background === true
  )
}

async function prepareNetworkServerForCall(
  userDataPath: string,
  environment: KnownRuntimeEnvironment
): Promise<void> {
  await ensureOrcadManagedTunnel(userDataPath, environment.id)
  restoreForwardsOverTunnel(environment)
  // Calls must restart managed servers stopped by idle timeout, kill or host reboot.
  const serving = await verifyOrcadManagedServing(userDataPath, environment.id)
  const crashLoop =
    serving.state === 'unverifiable' ? getManagedOrcadCrashLoopBrake().detail(environment.id) : null
  if (crashLoop) {
    // Fail with the reason instead of waiting out the status timeout against a stopped server.
    throw new OrcadCrashLoopError(crashLoop)
  }
  const createDeps = () => ({
    ...managedServerUpdateDeps(userDataPath),
    target: () => {
      const targetId = getOrcadSshDeployment(environment)?.sshTargetId
      return targetId ? (getSshTargetRegistryStore()?.getTarget(targetId) ?? null) : null
    },
    publish: publishRestoreUpdate
  })
  if (isStoppedElsewhere(serving)) {
    // Await redeployment: another desktop can stop the server mid-session.
    if (await redeployStoppedManagedOrcad(environment.id, createDeps)) {
      const targetId = getOrcadSshDeployment(environment)?.sshTargetId
      if (targetId) {
        await forgetLaunchSessionVerdictLazily(targetId)
      }
      // Redeployment may change the server port behind the existing forward.
      await rebuildOrcadManagedTunnel(userDataPath, environment.id)
    }
  } else {
    // Auto-restored hosts may never get an SSH connect to trigger their update.
    const update = updateManagedOrcadOnRestore(environment.id, createDeps)
    const targetId = getOrcadSshDeployment(environment)?.sshTargetId
    if (targetId) {
      // Publish the warning after update status settles; import lazily to break the publishing cycle.
      void Promise.resolve(update)
        .then(() => import('../../ssh/ssh-host-launch-session-note'))
        .then(({ noteEndedLaunchSshSession }) =>
          noteEndedLaunchSshSession(targetId, environment.id)
        )
        .catch(() => {})
    }
  }
}

// The tunnel proves the host served even when no update check or start publishes its status (#32484).
function restoreForwardsOverTunnel(environment: KnownRuntimeEnvironment): void {
  const targetId = getOrcadSshDeployment(environment)?.sshTargetId
  if (targetId) {
    void restoreManagedHostPortForwards(targetId, { tunnelUp: true })
  }
}

async function forgetLaunchSessionVerdictLazily(targetId: string): Promise<void> {
  // Import lazily because the note module publishes through this module.
  const { forgetLaunchSessionVerdict } = await import('../../ssh/ssh-host-launch-session-note')
  forgetLaunchSessionVerdict(targetId)
}

function isStoppedElsewhere(serving: OrcadManagedServing): boolean {
  return serving.state === 'unverifiable' && serving.detail === MANAGED_ORCAD_NOT_ACTIVATED_DETAIL
}

function publishRestoreUpdate(
  target: SshTarget,
  environmentId: string,
  phase: 'updating' | 'settled',
  note?: SshManagedServerUpdateNote
): void {
  publishHostServerStatus(
    target.id,
    phase === 'updating'
      ? { kind: 'setting-up', phase: 'updating' }
      : { kind: 'managed', environmentId, ...(note ? { update: note } : {}) }
  )
}

export function installManagedOrcadStartStatus(): void {
  setManagedOrcadStartListener({
    starting: (target) =>
      publishHostServerStatus(target.id, { kind: 'setting-up', phase: 'starting' }),
    settled: (target, environmentId, serving) => {
      if (serving.state === 'started') {
        void forgetLaunchSessionVerdictLazily(target.id).catch(() => {})
      }
      publishHostServerStatus(target.id, {
        kind: 'managed',
        environmentId,
        ...(serving.state === 'unverifiable' ? { serving } : {})
      })
    }
  })
}

export function publishResolvedChangedHostStatus(
  target: SshTarget,
  environmentId: string,
  automationsLeftDisabled = 0
): void {
  setSshHostServerStatus(target.id, {
    kind: 'managed',
    environmentId,
    ...(automationsLeftDisabled > 0 ? { automationsLeftDisabled } : {})
  })
  // Moves release the relay session; publish even when its stale status line is disconnected.
  broadcastSshState(
    target.id,
    connectionManager?.getState(target.id) ?? {
      targetId: target.id,
      status: 'disconnected',
      error: null,
      reconnectAttempt: 0
    }
  )
}

export function publishHostServerStatus(targetId: string, status: SshManagedServerStatus): void {
  setSshHostServerStatus(targetId, status)
  // Only a host with a connection state has a status line to refresh.
  const state = connectionManager?.getState(targetId)
  if (state) {
    broadcastSshState(targetId, { ...state, managedServer: status })
  }
}

/** Clear update/serving notes for this verified server while preserving other host routes. */
export function clearManagedServerNotes(targetId: string, environmentId: string): void {
  const current = getSshHostServerStatus(targetId)
  if (current?.kind !== 'managed' || current.environmentId !== environmentId) {
    return
  }
  if (current.update || current.serving) {
    // Updates can preserve the daemon; clearing its warning requires a verified restart.
    publishHostServerStatus(targetId, {
      kind: 'managed',
      environmentId,
      ...(current.launchSessionEnded ? { launchSessionEnded: true as const } : {})
    })
  }
}

/** A restart that verified a fresh daemon and a live launching session clears the warning. */
export function clearLaunchSessionNote(targetId: string, environmentId: string): void {
  const current = getSshHostServerStatus(targetId)
  if (current?.kind === 'managed' && current.environmentId === environmentId) {
    const { launchSessionEnded: _cleared, ...rest } = current
    publishHostServerStatus(targetId, rest)
  }
}
