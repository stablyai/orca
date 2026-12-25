import { hasCompleteNodeCli } from '../../../shared/remote-runtime/serve-supervisor/orcad-node-cli'
import { createLocalOrcadHostTransport } from '../../managed-server/install/orcad-local-host-transport'
import { ORCAD_INSTALL_MODEL } from '../../managed-server/install/remote-install-model'
import { isRemoteInstallComplete } from '../../managed-server/install/remote-versioned-install'
import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { installedOrcadRuntime, orcadCoreArtifacts } from './orcad-release-runtime'

/** Whether a staged slot still holds every artifact; a host stop ends the probe's process group. */
export async function probeOrcadSlotComplete(
  remoteDir: string,
  host: RemoteHostPlatform,
  signal: AbortSignal
): Promise<boolean> {
  const holds = (runtime: Parameters<typeof orcadCoreArtifacts>[0]): Promise<boolean> =>
    isRemoteInstallComplete(
      createLocalOrcadHostTransport({ signal }),
      { ...ORCAD_INSTALL_MODEL, requiredArtifacts: () => [...orcadCoreArtifacts(runtime)] },
      remoteDir,
      host,
      { signal }
    )
  const installed = installedOrcadRuntime()
  // A Bun server may have staged the release's Node build instead of its own kind.
  if (installed === 'standalone-bun' && (await holds(installed))) {
    return hasCompleteNodeCli(remoteDir, true)
  }
  return (await holds('node')) && (await hasCompleteNodeCli(remoteDir))
}

/** Single owned collector: coalesces follow-up sweeps, pauses while staging, and stops only on host shutdown. */
export function createOwnedSlotCollector(runPass: () => Promise<unknown>, signal: AbortSignal) {
  let active: Promise<void> | null = null
  let pending = false
  let paused = false
  const start = (): void => {
    if (active || !pending || paused || signal.aborted) {
      return
    }
    const run = (async () => {
      // Yield one turn so the operation that published ready status clears before collection starts.
      await Promise.resolve()
      while (pending && !paused && !signal.aborted) {
        pending = false
        await runPass().catch(() => undefined)
      }
    })().finally(() => {
      if (active === run) {
        active = null
      }
      start()
    })
    active = run
  }
  return {
    schedule: (): void => {
      if (!signal.aborted) {
        pending = true
        start()
      }
    },
    pauseForStaging: async (): Promise<void> => {
      paused = true
      await active
    },
    resumeAfterStaging: (): void => {
      paused = false
      start()
    },
    settled: async (): Promise<void> => {
      await active
    }
  }
}
