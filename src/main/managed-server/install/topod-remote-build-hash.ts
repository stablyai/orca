import { TOPOD_LAUNCHER_FILENAME } from '../../../shared/remote-runtime/topod-distribution/topod-artifacts'
import { TOPOD_BUILD_HASH_FILENAME } from '../../../shared/remote-runtime/topod-distribution/topod-build-identity'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { execTopodRemote, type TopodRemoteExecTarget } from './topod-remote-runtime-control'
import { topodWindowsSlotOpCommand } from './topod-remote-windows-node'
import { remoteSha256Command } from './remote-sha256-command'
import { TOPOD_BUILD_HASH_MARKER as BUILD_HASH_MARKER } from '../host-state/topod-windows-host-script'
import {
  isWindowsRemoteHost,
  joinRemotePath,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'

export async function readRemoteTopodBuildHash(
  target: TopodRemoteExecTarget,
  remoteInstallDir: string
): Promise<string> {
  const output = await execTopodRemote(
    target,
    remoteTopodBuildHashCommand(target.host, remoteInstallDir)
  )
  const match = output.match(new RegExp(`${BUILD_HASH_MARKER}\\s+([a-fA-F0-9]{16})`, 'u'))
  if (!match?.[1]) {
    throw new Error('Could not verify the installed topod build hash.')
  }
  return match[1].toLowerCase()
}

export function remoteTopodBuildHashCommand(
  host: RemoteHostPlatform,
  remoteInstallDir: string
): string {
  if (isWindowsRemoteHost(host)) {
    return topodWindowsSlotOpCommand(host, remoteInstallDir, 'build-hash', [
      joinRemotePath(host, remoteInstallDir, TOPOD_LAUNCHER_FILENAME)
    ])
  }
  const buildHashPath = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, TOPOD_BUILD_HASH_FILENAME)
  )
  const standalonePath = quotePosixShell(joinRemotePath(host, remoteInstallDir, 'topod'))
  const path = quotePosixShell(joinRemotePath(host, remoteInstallDir, TOPOD_LAUNCHER_FILENAME))
  // Prefer precomputed `.build-hash` for standalone Bun slots (avoids hashing a ~95 MB binary over SSH);
  // fall back to sha256sum/shasum on the launcher or standalone executable.
  return [
    `if [ -f ${standalonePath} ] && [ -r ${buildHashPath} ]; then`,
    `topo_hash=$(tr -d '\\r\\n' < ${buildHashPath});`,
    `case "$topo_hash" in [0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]) printf '%s %s\\n' ${quotePosixShell(BUILD_HASH_MARKER)} "$topo_hash"; exit 0;; esac; fi;`,
    `if [ -f ${standalonePath} ] && [ -r ${standalonePath} ]; then topo_target=${standalonePath};`,
    `elif [ -f ${path} ] && [ -r ${path} ]; then topo_target=${path}; else exit 1; fi;`,
    `topo_hash=$(${remoteSha256Command('"$topo_target"')});`,
    `case "$topo_hash" in [0-9a-fA-F][0-9a-fA-F]*) printf '%s %.16s\\n' ${quotePosixShell(BUILD_HASH_MARKER)} "$topo_hash";; esac`
  ].join(' ')
}
