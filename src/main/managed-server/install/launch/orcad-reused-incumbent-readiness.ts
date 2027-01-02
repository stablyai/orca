import type { ServeReadiness } from '../../../server/serve-readiness'
import {
  isWindowsRemoteHost,
  type RemoteHostPlatform
} from '../../../ssh/remote-host/ssh-remote-platform'
import type { OrcadLaunchSpec } from './orcad-remote-launch'
import {
  parseEndpointPort,
  parseOrcadRuntimeMetadataEndpoint,
  posixLiveSlotMetadataCommand
} from '../orcad-runtime-metadata-parse'

/** A reused slot process is the one that answered readiness: same PID, and its metadata names that runtime and port. */
export async function readinessMatchesReusedIncumbent(
  exec: (command: string) => Promise<string>,
  incumbent: {
    host: RemoteHostPlatform
    spec: Pick<OrcadLaunchSpec, 'userDataDir' | 'remoteInstallDir' | 'nodePath'>
    pid: number
  },
  readiness: ServeReadiness
): Promise<boolean> {
  const { host, spec, pid } = incumbent
  if (isWindowsRemoteHost(host)) {
    return true
  }
  if (!readiness.runtimeId) {
    return false
  }
  if (readiness.health?.pid !== undefined && readiness.health.pid !== pid) {
    return false
  }
  const raw = await exec(
    posixLiveSlotMetadataCommand({
      host,
      userDataDir: spec.userDataDir,
      remoteInstallDir: spec.remoteInstallDir,
      pid,
      legacyNodePath: spec.nodePath
    })
  )
  const meta = parseOrcadRuntimeMetadataEndpoint(raw, readiness.runtimeId)
  if (!meta || meta.pid !== pid) {
    return false
  }
  const readyPort = parseEndpointPort(readiness.boundEndpoint)
  return readyPort === null || readyPort === meta.port
}
