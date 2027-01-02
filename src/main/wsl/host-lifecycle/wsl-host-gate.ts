import {
  formatWslHostsPolicyBlockedArgument,
  formatWslHostsServeOnlyArgument,
  isWslHostsInternalGateOpen,
  noteWslHostsPolicyBlocked,
  noteWslHostsServeOnly,
  publishWslHostsGateState,
  resolveWslHostsGateState,
  type WslHostsGateState
} from '#shared/remote-runtime/wsl-hosts/wsl-host-internal-gate'
import type { OrcadDeploymentLink } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { RUNTIME_IDLE_STOPPED_ERROR_CODE } from '#shared/remote-runtime/orcad-lifecycle/orcad-idle-stop-signal'
import { RemoteRuntimeClientError } from '#shared/remote-runtime/remote-runtime-client-error'
import {
  wslHostRunRefusal,
  WSL_HOST_REMOVING_MESSAGE
} from './add-and-remove/wsl-host-add-admission'
import type {
  WslHostsMovedProjects,
  WslHostsPolicyState
} from '#shared/remote-runtime/wsl-hosts/wsl-hosts-policy'
import { noteWslHostFailure, wslHostAddFailureReason } from './wsl-host-failure-note'
import {
  noteWslMoveAutoMoveAtLaunch,
  noteWslMoveAutoMoveLive,
  resolvedWslMoveAutoMove
} from './wsl-move-auto-move-policy'
import { wslBridgeOffline } from './wsl-bridge-offline'
import { adoptWslBridgeOffline } from './wsl-bridge-offline-rollout'
import {
  isWslHostsSettingOn,
  type WslHostsSetting
} from '#shared/remote-runtime/wsl-hosts/wsl-hosts-setting'
import type { WslBridgeStaysOnReason } from '#shared/remote-runtime/wsl-hosts/wsl-bridge-hold-reason'
import { createListenerSet } from '#shared/collections/listener-set'

export const WSL_HOSTS_GATED_OFF_MESSAGE = 'WSL hosts are turned off for this launch of Orca.'

const runtimeCallRefusals = new WeakSet<Error>()

// Fixed for the run once main reads the disk; nothing can create a host or a move while not open.
let promoted: { hasSavedWslHost: boolean; hasWslMoveCutover: boolean } | null = null
// Also fixed for the run: a mid-run flip could pull a live host or an in-flight move from under the user.
let policyBlocked = false
// The cached remote policy this launch read; null when the internal gate was closed, so none was read.
let policyState: WslHostsPolicyState | null = null
// What a block asks for already-moved projects; `keep` whenever nothing blocks.
let movedProjects: WslHostsMovedProjects = 'keep'

// Unreadable state counts as absent: today's closed behavior.
async function readFact(fact: () => boolean | Promise<boolean>): Promise<boolean> {
  try {
    return await fact()
  } catch {
    return false
  }
}

// An unreadable policy is missing, which blocks nothing.
function readPolicy(read: (() => WslHostsPolicyState) | undefined): WslHostsPolicyState | null {
  if (!isWslHostsInternalGateOpen(process.env)) {
    return null
  }
  try {
    return read?.() ?? 'missing'
  } catch {
    return 'missing'
  }
}

function notePolicy(
  state: WslHostsPolicyState | null,
  moved: (() => WslHostsMovedProjects) | undefined
): void {
  policyState = state
  policyBlocked = state === 'block'
  noteWslHostsPolicyBlocked(policyBlocked)
  movedProjects = 'keep'
  if (policyBlocked && moved) {
    try {
      movedProjects = moved()
    } catch {
      // Unreadable: moved projects stay served, which is what a block alone does.
    }
  }
}

/**
 * Startup, before any gate check. A cached remote policy block closes an open internal gate, and a
 * closed gate with saved WSL work becomes `serve-only`, so blocking never strands a moved project.
 */
export async function configureWslHostsGate(facts: {
  hasSavedWslHost: () => boolean | Promise<boolean>
  hasWslMoveCutover: () => boolean | Promise<boolean>
  policy?: () => WslHostsPolicyState
  /** Read only when the policy blocks. */
  movedProjects?: () => WslHostsMovedProjects
}): Promise<void> {
  notePolicy(readPolicy(facts.policy), facts.movedProjects)
  promoted = wslHostsGateOpen()
    ? null
    : {
        hasSavedWslHost: await readFact(facts.hasSavedWslHost),
        hasWslMoveCutover: await readFact(facts.hasWslMoveCutover)
      }
  const state = wslHostsGateState()
  noteWslHostsServeOnly(state === 'serve-only')
  // Children inherit ORCA_INTERNAL_WSL_HOSTS even when a block closed it; this tells them the truth.
  publishWslHostsGateState(process.env, state)
}

/** Main's resolved gate, handed to the backend core it spawns so both read it the same way. */
export type WslHostsResolvedGate = {
  state: WslHostsGateState
  policy: WslHostsPolicyState | null
  movedProjects: WslHostsMovedProjects
  autoMove?: ReturnType<typeof resolvedWslMoveAutoMove>
  /** The bridge's end state for the run; absent from older mains, so off. */
  bridgeOffline?: boolean
}

export function resolvedWslHostsGate(): WslHostsResolvedGate {
  return {
    state: wslHostsGateState(),
    policy: policyState,
    movedProjects,
    autoMove: resolvedWslMoveAutoMove(),
    bridgeOffline: wslBridgeOffline()
  }
}

/**
 * The backend core takes main's gate instead of reading the disk, so a backend restarted mid-run
 * keeps main's launch answer rather than a newer cache or move journal.
 */
export function adoptWslHostsGate(gate: WslHostsResolvedGate): void {
  notePolicy(gate.policy, () => gate.movedProjects)
  adoptWslBridgeOffline(gate.bridgeOffline === true)
  if (gate.autoMove) {
    noteWslMoveAutoMoveAtLaunch(gate.autoMove.atLaunch, gate.autoMove.confirmed)
    if (gate.autoMove.liveCap !== null) {
      noteWslMoveAutoMoveLive(gate.autoMove.liveCap)
    }
  }
  // Serve-only is all that a promoted fact decides, so one stands for both.
  promoted =
    gate.state === 'open'
      ? null
      : { hasSavedWslHost: gate.state === 'serve-only', hasWslMoveCutover: false }
  noteWslHostsServeOnly(gate.state === 'serve-only')
  publishWslHostsGateState(process.env, gate.state)
}

export function wslHostsGateState(): WslHostsGateState {
  return resolveWslHostsGateState({
    gateOpen: wslHostsGateOpen(),
    hasSavedWslHost: promoted?.hasSavedWslHost ?? false,
    hasWslMoveCutover: promoted?.hasWslMoveCutover ?? false
  })
}

/** Argv for any window on the shared preload, which cannot read the disk to learn serve-only. */
export function wslHostsWindowArguments(): string[] {
  return [
    ...(policyBlocked ? [formatWslHostsPolicyBlockedArgument()] : []),
    ...(wslHostsGateState() === 'serve-only' ? [formatWslHostsServeOnlyArgument()] : [])
  ]
}

/**
 * Work that changes behaviour for projects the user already has needs the WSL hosts setting on
 * as well as the gate, so turning the setting off (rollback layer 1) undoes it.
 * A block learned this run undoes it too, the moment it lands.
 */
export function wslHostsOptedIn(settings: WslHostsSetting | null | undefined): boolean {
  return isWslHostsSettingOn(settings) && wslHostsAcceptNewWork()
}

/** Turns the move orchestrator's automatic starts off; the user's own moves still run. */
export const WSL_MOVE_ORCHESTRATOR_AUTO_ENV = 'ORCA_WSL_MOVE_AUTO'

/** Whether the orchestrator may start a move on its own now (Stage 2 also needs its rollout). */
export function wslMoveAutoStartsEnabled(settings: WslHostsSetting | null | undefined): boolean {
  return wslMoveAutoStartsRefusal(settings) === null
}

/** What keeps the orchestrator from starting moves here; null when nothing does. */
export function wslMoveAutoStartsRefusal(
  settings: WslHostsSetting | null | undefined
): WslBridgeStaysOnReason | null {
  if (
    process.env[WSL_MOVE_ORCHESTRATOR_AUTO_ENV] === '0' ||
    !isWslHostsInternalGateOpen(process.env)
  ) {
    return 'launch_variable'
  }
  if (!wslHostsAcceptNewWork()) {
    return 'policy_block'
  }
  return isWslHostsSettingOn(settings) ? null : 'hosts_setting_off'
}

/** The internal gate itself, less a remote policy block: adding hosts and starting moves need it. */
export function wslHostsGateOpen(): boolean {
  return isWslHostsInternalGateOpen(process.env) && !policyBlocked
}

// A block the live policy fetch cached during this run. It stops new work at once; the gate
// itself (and so what is served) changes only at the next launch, so nothing is stranded.
let liveBlockNoted = false
const newWorkListeners = createListenerSet()

/** The live policy fetch cached a block this run; one-way until the next launch re-reads the cache. */
export function noteWslHostsLivePolicyBlock(): void {
  if (liveBlockNoted || !wslHostsGateOpen()) {
    return
  }
  liveBlockNoted = true
  newWorkListeners.notify()
}

export const onWslHostsNewWorkChanged = newWorkListeners.subscribe

/** Adding hosts and starting moves: the gate open at launch, less a block learned since. */
export function wslHostsAcceptNewWork(): boolean {
  return wslHostsGateOpen() && !liveBlockNoted
}

/** The launch environment opened the gate, but the cached remote policy closed it for this run. */
export function wslHostsPolicyBlocked(): boolean {
  return policyBlocked
}

/** The cached remote policy this launch applied; null when the internal gate was closed. */
export function wslHostsAppliedPolicyState(): WslHostsPolicyState | null {
  return policyState
}

/** What this run's block asks for moved projects; null when nothing blocks. */
export function wslHostsAppliedMovedProjects(): WslHostsMovedProjects | null {
  return policyBlocked ? movedProjects : null
}

/** Saved hosts and moved projects stay reachable: `open` or `serve-only`. */
export function wslHostsServing(): boolean {
  return wslHostsGateState() !== 'closed'
}

/** A persisted WSL host while the gate is closed: left on disk, but never listed or reached. */
export function isGatedOffWslHost(environment: {
  orcadDeployment?: OrcadDeploymentLink | null
}): boolean {
  return environment.orcadDeployment?.kind === 'wsl' && !wslHostsServing()
}

export function assertWslHostReachable(environment: {
  orcadDeployment?: OrcadDeploymentLink | null
}): void {
  if (isGatedOffWslHost(environment)) {
    throw new Error(WSL_HOSTS_GATED_OFF_MESSAGE)
  }
}

export function assertWslHostRunAllowed(
  gate: Parameters<typeof wslHostRunRefusal>[0],
  removing: ReadonlySet<string>,
  environmentId: string
): void {
  const refusal = wslHostRunRefusal(gate)
  if (refusal || removing.has(environmentId)) {
    throw noteWslHostFailure(
      new Error(refusal?.message ?? WSL_HOST_REMOVING_MESSAGE),
      refusal ? wslHostAddFailureReason(refusal) : 'no_host'
    )
  }
}

export function wslHostRuntimeCallGuard(
  message: string,
  reason: 'parked' | 'unavailable' | 'idle',
  data?: { terminalsGone: boolean }
): Error {
  const error =
    // Only this class reaches a window with its code; IPC keeps nothing but another error's message.
    reason === 'idle'
      ? new RemoteRuntimeClientError(RUNTIME_IDLE_STOPPED_ERROR_CODE, message, { data })
      : new Error(message)
  if (reason !== 'idle') {
    runtimeCallRefusals.add(error)
  }
  return noteWslHostFailure(error, reason === 'parked' ? 'distro_stopped' : 'not_connected')
}

/** Marks the two call-guard refusals whose mutation frame has not been created yet. */
export function withWslHostRuntimeCallRequestUnsent(error: Error): Error {
  return runtimeCallRefusals.has(error)
    ? new RemoteRuntimeClientError('remote_runtime_unavailable', error.message, {
        data: { requestSent: false }
      })
    : error
}
