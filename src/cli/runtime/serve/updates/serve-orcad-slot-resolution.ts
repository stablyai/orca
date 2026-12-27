/** Resolves an installed slot to something a supervisor may start. */
import type { ServeRuntimeSelection } from '../../../../shared/remote-runtime/serve-supervisor/orcad-local-serve-selection'
import type { OrcadRuntimeFallbackState } from '../../../../shared/remote-runtime/orcad-distribution/orcad-runtime-fallback'
import {
  ORCAD_STANDALONE_TARBALL_CORE_ARTIFACTS,
  ORCAD_TARBALL_CORE_ARTIFACTS
} from '../../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import type { OrcadHostTransport } from '../../../../main/managed-server/install/orcad-host-transport'
import {
  computeRemoteInstallDir,
  isRemoteInstallComplete,
  ORCAD_INSTALL_MODEL
} from '../../../../main/managed-server/orcad-serve-update-runtime'
import type { RemoteHostPlatform } from '../../../../main/ssh/remote-host/ssh-remote-platform'
import { resolveOrcadSlotRuntime } from './serve-orcad-pinned-runtime'

export type ResolvedActiveOrcadSlot = Extract<ServeRuntimeSelection, { kind: 'orcad' }> & {
  slotDir: string
  nodeSha256: string | null
  appVersion: string
}

export type SupervisedOrcadBootBlocked = {
  kind: 'blocked'
  code: string
  /** The slot the record names as active, when one could be read. */
  slot: string | null
  /** Another run or a later attempt may clear it; otherwise an operator must. */
  retry: boolean
  diagnostic: string
}

export type SupervisedOrcadBootOptions = {
  appRoot: string
  userDataPath: string
  conn: OrcadHostTransport
  host: RemoteHostPlatform
  log?: (line: string) => void
  /** This run's runtime verdict, only while a full disk keeps it from being saved. */
  unsavedVerdict?: OrcadRuntimeFallbackState['failed']
}

/** Null names what is missing through `onMissing`; a slot is usable only with its executable runtime. */
export async function resolveSupervisedOrcadSlot(
  options: SupervisedOrcadBootOptions,
  version: string,
  appVersion: string,
  onMissing: (what: string) => void
): Promise<ResolvedActiveOrcadSlot | null> {
  const slotDir = computeRemoteInstallDir(ORCAD_INSTALL_MODEL, options.userDataPath, version)
  const resolved = await resolveOrcadSlotRuntime(options, slotDir)
  if (!resolved) {
    onMissing('its runtime executable or a valid CLI package')
    return null
  }
  const required = resolved.isStandalone
    ? ORCAD_STANDALONE_TARBALL_CORE_ARTIFACTS
    : ORCAD_TARBALL_CORE_ARTIFACTS
  const complete = await isRemoteInstallComplete(
    options.conn,
    { ...ORCAD_INSTALL_MODEL, requiredArtifacts: () => [...required] },
    slotDir,
    options.host
  )
  if (!complete) {
    onMissing('a required slot file')
    return null
  }
  return {
    kind: 'orcad',
    runtime: resolved.runtime,
    entry: resolved.entry,
    version,
    slotDir,
    nodeSha256: resolved.nodeSha256,
    appVersion
  }
}
