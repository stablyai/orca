import { resolveEnvironment } from '#shared/remote-runtime/host-store/runtime-environment-store'
import {
  getOrcadSshDeployment,
  type KnownRuntimeEnvironment
} from '#shared/remote-runtime/host-catalog/runtime-environments'
import { classifyRuntimeEnvironmentHost } from '#shared/remote-runtime/host-catalog/runtime-environment-host-kind'
import {
  sshManagedServerIsDown,
  type SshManagedServerServingNote,
  type SshManagedServerStatus,
  type SshManagedServerUpdateNote,
  type SshTarget
} from '#shared/remote-runtime/ssh/ssh-types'
import { setManagedOrcadStartListener } from '../../../managed-server/lifecycle/orcad-managed-start-listener'
import {
  getSshHostServerStatus,
  setSshHostServerStatus
} from '../../../ssh/host-server/ssh-host-server-status'
import { getSshTargetRegistryStore } from '../../../ssh/targets/ssh-target-registry'
import { connectionManager } from '../../../ssh/application/ssh-application-context'
import { explainedSshConnectError } from '../../../ssh/connection/explained-ssh-connect-error'
import {
  getWslHostPhoneGate,
  getWslHostService
} from '../../../wsl/host-lifecycle/wsl-host-service-instance'
import { assertWslHostReachable } from '../../../wsl/host-lifecycle/wsl-host-gate'
import { isWslHostIdleStopped } from '../../../wsl/host-lifecycle/wsl-host-idle-stop'
import {
  phoneWakeFor,
  type PhoneWake,
  wslHostPhoneRefusal
} from '../../../wsl/host-lifecycle/connecting/wsl-host-phone-reach'
import type { RelayedClientAudience } from '#shared/remote-runtime/relay/relayed-client-audience'
import { broadcastSshState } from '../../../ssh/application/ssh-renderer-broadcast'
import { restoreManagedHostPortForwards } from '../../../ssh/port-forwarding/ssh-managed-port-forward-restore'
import { rememberManagedServerNotes, takeMoveNotes } from './managed-server-notes-over-setup'
import { restoreManagedHostLegacyMigrationState } from './managed-orcad-migration-recovery'
import { recipeVmWakeIntentFor } from '#shared/remote-runtime/recipe-vm-wake'
import { prepareRecipeVm } from './runtime-environment-recipe-vm-wake'

/** `wslStart: 'never'` serves a WSL host only while it runs: a paired phone never boots a distro.
 *  `recipeVmHoldMs` bounds how long an open of a sleeping recipe VM workspace is held.
 *  `background`: a poll, no use of an idle host. `wake`: the user's call, which may boot a WSL
 *  host Orca stopped idle (nothing else does). `audience`: who a refusal is worded for, when it
 *  is not a phone (a paired desktop/web client relayed to the host). */
export type ManagedRuntimeCallPreparation = {
  wslStart?: 'never'
  audience?: RelayedClientAudience
  recipeVmHoldMs?: number
  background?: boolean
  wake?: boolean
  /** An explicit act (a relayed client's own word for it): it may reconnect a host that is down. */
  personAsked?: boolean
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
        phoneWakeFor(method, preparation?.background === true)
      )
      break
    case 'network':
    case 'ssh':
      await prepareNetworkServerForCall(userDataPath, environment).catch((error: unknown) => {
        throw explainedSshConnectError(error)
      })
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

/** A status read without a wake dials on its own: join a running wake (a poll never), or refuse. */
export async function holdStatusReadToIdleStop(
  environmentId: string,
  background: boolean
): Promise<void> {
  if (isWslHostIdleStopped(environmentId)) {
    await getWslHostService()?.ensureForRuntimeCall(environmentId, undefined, false, background)
  }
}

/** Like the wake, for a caller that must not boot the distro: does nothing once that has stopped too. */
export async function reconnectIdleStoppedWslHost(environmentId: string): Promise<void> {
  if (isWslHostIdleStopped(environmentId)) {
    await getWslHostService()?.reconnectRequested(environmentId, true)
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
      throw wslHostPhoneRefusal('unavailable', distro ?? environment.id, preparation.audience)
    }
    await gate.requireRunningWithoutStart(
      environment.id,
      phoneWake,
      preparation.audience,
      preparation.personAsked === true
    )
    return
  }
  // Reached over the wsl.exe bridge; connects only when an open project or terminal needs it.
  await getWslHostService()?.ensureForRuntimeCall(
    environment.id,
    undefined,
    preparation?.wake === true,
    preparation?.background === true,
    preparation?.personAsked === true
  )
}

// Lazy: the managed tunnel/serving/update stack stays cold until a network or SSH server is called.
function loadManagedServerStack() {
  return Promise.all([
    import('../../../managed-server/lifecycle/orcad-managed-tunnel'),
    import('../../../managed-server/lifecycle/orcad-managed-serving-verify'),
    import('../../../managed-server/lifecycle/orcad-managed-crash-loop'),
    import('../../../managed-server/lifecycle/orcad-managed-serving'),
    import('../../../managed-server/lifecycle/updates/orcad-managed-update-on-restore'),
    import('../../../ssh/host-server/managed-server-update-deps')
  ])
}

async function prepareNetworkServerForCall(
  userDataPath: string,
  environment: KnownRuntimeEnvironment
): Promise<void> {
  const [
    { ensureOrcadManagedTunnel, rebuildOrcadManagedTunnel },
    { verifyOrcadManagedServing },
    { getManagedOrcadCrashLoopBrake, OrcadCrashLoopError },
    { MANAGED_ORCAD_NOT_ACTIVATED_DETAIL },
    { redeployStoppedManagedOrcad, updateManagedOrcadOnRestore },
    { managedServerUpdateDeps }
  ] = await loadManagedServerStack()
  const resolvedEnvironment = await ensureOrcadManagedTunnel(userDataPath, environment.id)
  restoreForwardsOverTunnel(resolvedEnvironment)
  // Calls must restart managed servers stopped by idle timeout, kill or host reboot.
  const serving = await verifyOrcadManagedServing(userDataPath, resolvedEnvironment.id)
  const sshTargetId = getOrcadSshDeployment(resolvedEnvironment)?.sshTargetId
  if (sshTargetId && serving.state !== 'unverifiable') {
    clearManagedServerServingNote(sshTargetId, environment.id)
  }
  restoreManagedHostLegacyMigrationState(userDataPath, resolvedEnvironment, serving)
  const crashLoop =
    serving.state === 'unverifiable' ? getManagedOrcadCrashLoopBrake().detail(environment.id) : null
  if (crashLoop) {
    // Fail with the reason instead of waiting out the status timeout against a stopped server.
    throw new OrcadCrashLoopError(crashLoop)
  }
  const createDeps: Parameters<typeof redeployStoppedManagedOrcad>[1] = () => ({
    ...managedServerUpdateDeps(userDataPath),
    ensureServing: (environmentId) => verifyOrcadManagedServing(userDataPath, environmentId),
    stillConnected: (target, environmentId) => {
      const status = getSshHostServerStatus(target.id)
      return (
        connectionManager?.getState(target.id)?.status === 'connected' &&
        status?.kind === 'managed' &&
        status.environmentId === environmentId
      )
    },
    target: () => {
      const targetId = getOrcadSshDeployment(environment)?.sshTargetId
      return targetId ? (getSshTargetRegistryStore()?.getTarget(targetId) ?? null) : null
    },
    publish: (target, environmentId, phase, note) =>
      publishRestoreUpdate(target, environmentId, phase, note, serving.state !== 'unverifiable')
  })
  const stoppedElsewhere =
    serving.state === 'unverifiable' && serving.detail === MANAGED_ORCAD_NOT_ACTIVATED_DETAIL
  if (stoppedElsewhere) {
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
        .then(() => import('./ssh-host-launch-session-note'))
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
  const { forgetLaunchSessionVerdict } = await import('./ssh-host-launch-session-note')
  forgetLaunchSessionVerdict(targetId)
}

export function publishRestoreUpdate(
  target: SshTarget,
  environmentId: string,
  phase: 'updating' | 'settled',
  note: SshManagedServerUpdateNote | undefined,
  /** Whether the server answered just before this check. */
  answered: boolean
): void {
  if (phase === 'updating') {
    rememberManagedServerNotes(target.id)
    publishHostServerStatus(target.id, { kind: 'setting-up', phase: 'updating' })
    return
  }
  const current = getSshHostServerStatus(target.id)
  // Neither note outlives an update, which leaves the status "setting up".
  const { serving, launchSessionEnded } =
    current?.kind === 'managed' && current.environmentId === environmentId ? current : {}
  publishHostServerStatus(target.id, {
    kind: 'managed',
    environmentId,
    ...takeMoveNotes(target.id, environmentId),
    ...(note ? { update: note } : {}),
    ...(serving && !answered ? { serving } : {}),
    ...(launchSessionEnded ? { launchSessionEnded } : {})
  })
}

/** The note that tells the user why the server can't run, if the card shows one. */
function explainedNoteOn(
  targetId: string,
  environmentId: string
): SshManagedServerServingNote | undefined {
  const current = getSshHostServerStatus(targetId)
  const serving =
    current?.kind === 'managed' && current.environmentId === environmentId
      ? current.serving
      : undefined
  return sshManagedServerIsDown(serving) ? serving : undefined
}

export function installManagedOrcadStartStatus(): void {
  setManagedOrcadStartListener({
    starting: (target) => {
      rememberManagedServerNotes(target.id)
      const current = getSshHostServerStatus(target.id)
      // Tried again every few seconds; the card must not flash "Connected" each time.
      if (current?.kind === 'managed' && sshManagedServerIsDown(current.serving)) {
        return
      }
      publishHostServerStatus(target.id, { kind: 'setting-up', phase: 'starting' })
    },
    answered: (target, environmentId) => {
      if (explainedNoteOn(target.id, environmentId)) {
        clearManagedServerNotes(target.id, environmentId)
      }
    },
    settled: (target, environmentId, serving) => {
      // Asked again every few seconds; only a new reason is news.
      const shown = explainedNoteOn(target.id, environmentId)
      if (
        shown &&
        serving.state === 'unverifiable' &&
        shown.programMissing === serving.programMissing &&
        shown.hostWrites === serving.hostWrites &&
        shown.notStarted === serving.notStarted
      ) {
        return
      }
      if (serving.state === 'started') {
        void forgetLaunchSessionVerdictLazily(target.id).catch(() => {})
      }
      publishHostServerStatus(target.id, {
        kind: 'managed',
        environmentId,
        ...takeMoveNotes(target.id, environmentId),
        ...(serving.state === 'unverifiable' ? { serving } : {})
      })
    }
  })
}

export function publishResolvedChangedHostStatus(
  target: SshTarget,
  environmentId: string,
  automationsLeftDisabled: string[] = []
): void {
  setSshHostServerStatus(target.id, {
    kind: 'managed',
    environmentId,
    ...(automationsLeftDisabled.length > 0 ? { automationsLeftDisabled } : {})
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
  const { update, serving, ...others } = current
  if (update || serving) {
    publishHostServerStatus(targetId, others)
  }
}

/** A server that answers without a start of ours settles only the note that it was silent. */
function clearManagedServerServingNote(targetId: string, environmentId: string): void {
  const current = getSshHostServerStatus(targetId)
  if (current?.kind === 'managed' && current.environmentId === environmentId && current.serving) {
    const { serving: _cleared, ...rest } = current
    publishHostServerStatus(targetId, rest)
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
