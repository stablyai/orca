import { SCHEMA_VERSION } from '../../shared/orca-profiles/constants'
import {
  getLocalBuildCompatibilityError,
  type LocalBuildCompatibility
} from '../../shared/remote-runtime/orcad-distribution/local-build-compatibility'
import { DegradedDaemonPtyProvider } from '../daemon/providers/routing/degraded-daemon-pty-provider'
import {
  ensureDaemonPtyProviderInitialized,
  getDaemonProvider,
  isDeferredDaemonInitPending,
  withDeferredDaemonEmptyProof
} from '../daemon/providers/lifecycle/daemon-provider-state'
import { getAllDaemonAdapters } from '../daemon/providers/lifecycle/daemon-provider-routing'
import { getLocalPtyProvider } from '../ipc/pty/provider/registry'
import { LocalPtyProvider } from '../providers/local-pty/local-pty-provider'

export type LocalBuildCompatibilityResult = {
  liveTerminalCount: number
  liveDaemonProtocols: number[]
}

async function getLiveDaemonProtocols(): Promise<{
  count: number
  protocols: number[]
}> {
  let provider = getDaemonProvider()
  if (!provider) {
    const localProvider = getLocalPtyProvider()
    if (!(localProvider instanceof LocalPtyProvider)) {
      throw new Error('Could not verify terminal preservation. Restart Quibo and try again.')
    }
    // Check fallback PTYs under the deferred admission fence so no queued daemon launch can race the empty snapshot.
    const emptySnapshot = await withDeferredDaemonEmptyProof(async () => {
      if ((await localProvider.listProcesses()).length > 0) {
        throw new Error(
          'Local build switching is blocked while non-persistent fallback terminals are running.'
        )
      }
      const protocols: number[] = []
      return { count: 0, protocols }
    })
    if (emptySnapshot.empty) {
      return emptySnapshot.value
    }
    provider = getDaemonProvider()
    if (!provider && isDeferredDaemonInitPending()) {
      provider = await ensureDaemonPtyProviderInitialized()
    }
    provider ??= getDaemonProvider()
    if (!provider) {
      if ((await localProvider.listProcesses()).length > 0) {
        throw new Error(
          'Local build switching is blocked while non-persistent fallback terminals are running.'
        )
      }
      throw new Error('The terminal service is still starting. Try again in a moment.')
    }
  }
  if (provider instanceof DegradedDaemonPtyProvider) {
    throw new Error(
      'Local build switching is blocked while the terminal service is in fallback mode. Restart Quibo first.'
    )
  }
  const sessions = await Promise.all(
    getAllDaemonAdapters(provider).map(async (adapter) => ({
      protocol: adapter.protocolVersion,
      count: (await adapter.listSessions()).length
    }))
  )
  return {
    count: sessions.reduce((sum, entry) => sum + entry.count, 0),
    protocols: sessions.filter((entry) => entry.count > 0).map((entry) => entry.protocol)
  }
}

export async function assertLocalBuildCompatibility(
  target: LocalBuildCompatibility
): Promise<LocalBuildCompatibilityResult> {
  const stateCompatibilityError = getLocalBuildCompatibilityError(target, SCHEMA_VERSION, [])
  if (stateCompatibilityError) {
    throw new Error(stateCompatibilityError)
  }
  const live = await getLiveDaemonProtocols()
  const compatibilityError = getLocalBuildCompatibilityError(target, SCHEMA_VERSION, live.protocols)
  if (compatibilityError) {
    throw new Error(compatibilityError)
  }
  return {
    liveTerminalCount: live.count,
    liveDaemonProtocols: [...new Set(live.protocols)].sort((left, right) => left - right)
  }
}
