import { readFile } from 'node:fs/promises'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { heldNewerDaemonGenerations } from '../routing/daemon-newer-protocol-hold'
import { sameEndpointIdentity } from '../../endpoint/identity/daemon-endpoint-incarnation'
import { parseDaemonPidFile } from '../../endpoint/identity/daemon-pid-file-parse'
import {
  endpointIsProvenDead,
  probeSocketConnect
} from '../../endpoint/publication/daemon-endpoint-probe'
import {
  hasErrorCode,
  inspectProcessSignal,
  queryWindowsProcess
} from '../../endpoint/identity/daemon-process-inspection'
import { isWindowsProcessTableAvailable } from '../../../windows/windows-process-table'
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
}

export type DaemonProviderLifecycleView =
  | { kind: 'never-installed'; isCurrent: () => boolean }
  | { kind: 'uncertainty' }
  | {
      kind: 'installed'
      provider: DaemonProvider
      isCurrent: () => boolean
    }
  | { kind: 'exited'; provider: DaemonPtyAdapter; pid: number; isCurrent: () => boolean }

async function processMissing(pid: number, signal?: AbortSignal): Promise<boolean> {
  if (process.platform !== 'win32') {
    return inspectProcessSignal(pid) === 'missing'
  }
  return (
    isWindowsProcessTableAvailable() &&
    (await waitForPromiseWithSignal(queryWindowsProcess(pid), signal)).status === 'missing'
  )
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
  const valid = () =>
    getProvider() === provider &&
    revision === state.revision &&
    !signal?.aborted &&
    (!options || Date.now() < options.deadlineMs)
  const installed: DaemonProviderLifecycleView = {
    kind: 'installed',
    provider,
    isCurrent: () => {
      if (!valid()) {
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
  const eligible = guarded()
  const { socketPath, pidPath } = provider.getDaemonEndpointPaths()
  try {
    const outcome = await probeSocketConnect(socketPath, {
      signal,
      timeoutMs: options && options.deadlineMs - Date.now()
    })
    throwIfSignalAborted(signal)
    if (!valid()) {
      return unknown
    }
    if (outcome === 'connected') {
      // A listener invalidates outstanding absence reads, but only a hello can identify its owner.
      if (prior && state.entry === prior) {
        state.entry = { ...prior }
      }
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
    const current = () => valid() && matches() && guarded() && state.entry === prior
    if (!current()) {
      return unknown
    }
    try {
      const record = parseDaemonPidFile(
        await waitForPromiseWithSignal(readFile(pidPath, 'utf8'), signal)
      )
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
    if (!current() || (!prior && !(await processMissing(identity.pid, signal)))) {
      return unknown
    }
    throwIfSignalAborted(signal)
    if (!current()) {
      return unknown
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
