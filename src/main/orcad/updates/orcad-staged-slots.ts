import { ORCAD_TARBALL_CORE_ARTIFACTS } from '../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { createLocalOrcadHostTransport } from '../../managed-server/install/orcad-local-host-transport'
import { ORCAD_INSTALL_MODEL } from '../../managed-server/install/remote-install-model'
import { isRemoteInstallComplete } from '../../managed-server/install/remote-versioned-install'
import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

/** Whether a staged slot still holds every artifact; a host stop ends the probe's process group. */
export function probeOrcadSlotComplete(
  remoteDir: string,
  host: RemoteHostPlatform,
  signal: AbortSignal
): Promise<boolean> {
  return isRemoteInstallComplete(
    createLocalOrcadHostTransport({ signal }),
    { ...ORCAD_INSTALL_MODEL, requiredArtifacts: () => [...ORCAD_TARBALL_CORE_ARTIFACTS] },
    remoteDir,
    host,
    { signal }
  )
}

/**
 * Collection of superseded slots behind an answer that is already published. It is best effort:
 * the next update operation takes the slot store over by cancelling it, and a later pass collects
 * whatever it left.
 */
export function createSupersededSlotCollection(
  collect: (keepSlotDirs: readonly string[], signal: AbortSignal) => Promise<unknown>,
  hostSignal: AbortSignal
): {
  start: (keepSlotDirs: readonly string[]) => void
  /** Cancels a running collection and resolves once none is running. */
  yield: () => Promise<void>
  settled: () => Promise<void>
} {
  let running: { stop: AbortController; settled: Promise<void> } | null = null
  const yieldStore = async (): Promise<void> => {
    running?.stop.abort(new Error('A new update operation took over.'))
    await running?.settled
  }
  return {
    start: (keepSlotDirs) => {
      const stop = new AbortController()
      const signal = AbortSignal.any([hostSignal, stop.signal])
      // After any earlier one has let go: two collections never walk the slot store together.
      const settled = yieldStore()
        .then(() => collect(keepSlotDirs, signal))
        .then(
          () => undefined,
          () => undefined
        )
        .then(() => {
          if (running?.settled === settled) {
            running = null
          }
        })
      running = { stop, settled }
    },
    yield: yieldStore,
    settled: () => running?.settled ?? Promise.resolve()
  }
}
