import { readFile } from 'node:fs/promises'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { heldNewerDaemonGenerations } from '../routing/daemon-newer-protocol-hold'
import { sameEndpointIdentity } from '../../endpoint/identity/daemon-endpoint-incarnation'
import {
  parseDaemonPidFile,
  type ParsedDaemonPid
} from '../../endpoint/identity/daemon-pid-file-parse'
import {
  endpointIsProvenDead,
  probeSocketConnect
} from '../../endpoint/publication/daemon-endpoint-probe'
import {
  hasErrorCode,
  inspectProcessSignal
} from '../../endpoint/identity/daemon-process-inspection'
import { readNativeWindowsProcessIdentityTableFresh } from '../../../windows/windows-process-table'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import {
  providerRelaySpawnRevision,
  providerRelayStartsCovered,
  tracksProviderRelayOwnership
} from '../../../provider-relay/provider-relay-ownership'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../shared/concurrency/abort-signal-reason'
import { isDaemonRestartInFlight } from './daemon-restart-state'
import type { DaemonSpawner } from '../../launch/daemon-spawner'
import { getCurrentDaemonAdapter, type DaemonProvider } from './daemon-provider-routing'

export type DaemonExitState = {
  entry: { identity: DaemonEndpointIdentity; matches: () => boolean } | null
  revision: number
  listenerRevision: number
}

export type DaemonProviderLifecycleView =
  | { kind: 'never-installed'; isCurrent: () => boolean }
  | { kind: 'uncertainty'; occupied?: { record: ParsedDaemonPid; isCurrent: () => boolean } }
  | {
      kind: 'installed'
      provider: DaemonProvider
      isCurrent: () => boolean
    }
  | { kind: 'exited'; provider: DaemonPtyAdapter; pid: number; isCurrent: () => boolean }

async function inspectPid(pid: number, signal?: AbortSignal) {
  if (process.platform !== 'win32') {
    return inspectProcessSignal(pid)
  }
  const rows = await waitForPromiseWithSignal(readNativeWindowsProcessIdentityTableFresh(), signal)
  return rows.some((row) => row.pid === pid) ? 'occupied' : 'missing'
}

// The route survives disconnect so a terminal can still recover through its original spawner.
export async function observeDaemonProvider(
  state: DaemonExitState,
  getProvider: () => DaemonProvider | null,
  getSpawner: () => DaemonSpawner | null,
  options?: {
    deadlineMs: number
    signal: AbortSignal
  }
): Promise<DaemonProviderLifecycleView> {
  const signal = options?.signal
  throwIfSignalAborted(signal)
  const provider = getProvider()
  if (!provider) {
    return { kind: 'never-installed', isCurrent: () => getProvider() === null }
  }
  if (state.entry && !state.entry.matches()) {
    state.entry = null
  }
  const prior = state.entry
  const revision = state.revision
  const sameRoute = () => getProvider() === provider && revision === state.revision
  const valid = () =>
    sameRoute() && !signal?.aborted && (!options || Date.now() < options.deadlineMs)
  const connected =
    provider instanceof DaemonPtyAdapter && provider.isClientConnected() ? provider : null
  const connection = connected?.getConnectionOrdinal()
  const installed: DaemonProviderLifecycleView = {
    kind: 'installed',
    provider,
    isCurrent: () => {
      if (!sameRoute() || connected?.getConnectionOrdinal() !== connection) {
        return false
      }
      if (!prior) {
        return true
      }
      const current = getCurrentDaemonAdapter(provider).getDaemonIdentity()
      return !!current && !sameEndpointIdentity(current, prior.identity)
    }
  }
  if (
    !tracksProviderRelayOwnership() ||
    !(provider instanceof DaemonPtyAdapter) ||
    provider.isClientConnected()
  ) {
    return installed
  }

  const unknown = { kind: 'uncertainty' } as const
  const owner = getSpawner()
  const handle = owner?.getHandle()
  const snapshot = provider.getIdleDisconnectedIncarnation()
  const starts = providerRelaySpawnRevision()
  const held = heldNewerDaemonGenerations()
  const guarded = () => {
    const now = heldNewerDaemonGenerations()
    return (
      tracksProviderRelayOwnership() &&
      starts !== null &&
      starts === providerRelaySpawnRevision() &&
      providerRelayStartsCovered(new Set()) &&
      !isDaemonRestartInFlight() &&
      !held.protocols.length &&
      now.protocols === held.protocols &&
      now.instances === held.instances &&
      now.runtimeDir === held.runtimeDir
    )
  }
  const listenerRevision = state.listenerRevision
  const eligible = guarded()
  const { socketPath, pidPath } = provider.getDaemonEndpointPaths()
  const probe = async () => {
    const outcome = await probeSocketConnect(socketPath, {
      signal,
      timeoutMs: options && options.deadlineMs - Date.now()
    })
    // A listener invalidates even the first in-flight absence read, before an entry exists.
    if (outcome === 'connected' && getProvider() === provider) {
      state.listenerRevision++
    }
    return outcome
  }
  try {
    const outcome = await probe()
    throwIfSignalAborted(signal)
    if (!valid()) {
      return unknown
    }
    if (outcome === 'connected') {
      return installed
    }
    if (!endpointIsProvenDead(outcome) || !eligible || !snapshot || !owner || !handle || !pidPath) {
      return unknown
    }
    const { identity, ordinal } = snapshot
    if (
      !Number.isSafeInteger(identity.pid) ||
      identity.pid <= 0 ||
      !Number.isFinite(identity.startedAtMs) ||
      !identity.launchNonce
    ) {
      return unknown
    }
    const matches = () => {
      const current = provider.getIdleDisconnectedIncarnation()
      return (
        getProvider() === provider &&
        getSpawner() === owner &&
        owner.getHandle() === handle &&
        !!handle.authenticatedIdentity &&
        sameEndpointIdentity(handle.authenticatedIdentity, identity) &&
        current?.ordinal === ordinal &&
        sameEndpointIdentity(current.identity, identity) &&
        current.socketPath === socketPath &&
        current.pidPath === pidPath
      )
    }
    const current = () =>
      valid() &&
      listenerRevision === state.listenerRevision &&
      matches() &&
      guarded() &&
      state.entry === prior
    if (!current()) {
      return unknown
    }
    let record: ParsedDaemonPid | null = null
    try {
      record = parseDaemonPidFile(await waitForPromiseWithSignal(readFile(pidPath, 'utf8'), signal))
      if (
        !record ||
        record.pid !== identity.pid ||
        record.startedAtMs !== identity.startedAtMs ||
        record.launchNonce !== identity.launchNonce
      ) {
        return unknown
      }
    } catch (error) {
      if (!hasErrorCode(error, 'ENOENT')) {
        throw error
      }
    }
    throwIfSignalAborted(signal)
    if (!current()) {
      return unknown
    }
    if (!prior) {
      const status = await inspectPid(identity.pid, signal)
      throwIfSignalAborted(signal)
      if (!current()) {
        return unknown
      }
      if (status !== 'missing') {
        // A reused Linux PID can inform diagnostics, never inventory or retirement.
        return (status === 'occupied' || status === 'permission_denied') &&
          process.platform === 'linux' &&
          record?.linuxStartTicks
          ? { kind: 'uncertainty', occupied: { record, isCurrent: current } }
          : unknown
      }
      // The successor can publish its socket before updating the PID record.
      const confirmation = await probe()
      throwIfSignalAborted(signal)
      if (!endpointIsProvenDead(confirmation) || !current()) {
        return unknown
      }
    }
    const entry = prior ?? { identity, matches }
    if (!prior) {
      state.revision++
    }
    state.entry = entry
    return {
      kind: 'exited',
      provider,
      pid: identity.pid,
      isCurrent: () =>
        state.entry === entry &&
        listenerRevision === state.listenerRevision &&
        matches() &&
        guarded() &&
        !signal?.aborted &&
        (!options || Date.now() < options.deadlineMs)
    }
  } catch {
    throwIfSignalAborted(signal)
    return unknown
  }
}
