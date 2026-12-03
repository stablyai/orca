import { ORCAD_LAUNCHER_FILENAME } from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { execOrcadRemote, type OrcadRemoteExecTarget } from './orcad-remote-runtime-control'
import { orcadWindowsSlotOpCommand } from './orcad-remote-windows-node'
import { ORCAD_BUILD_HASH_MARKER as BUILD_HASH_MARKER } from '../host-state/orcad-windows-host-script'
import {
  isWindowsRemoteHost,
  joinRemotePath,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'

export async function readRemoteOrcadBuildHash(
  target: OrcadRemoteExecTarget,
  remoteInstallDir: string
): Promise<string> {
  const output = await execOrcadRemote(
    target,
    remoteOrcadBuildHashCommand(target.host, remoteInstallDir)
  )
  const match = output.match(new RegExp(`${BUILD_HASH_MARKER}\\s+([a-fA-F0-9]{16})`, 'u'))
  if (!match?.[1]) {
    throw new Error('Could not verify the installed orcad build hash.')
  }
  return match[1].toLowerCase()
}

export function remoteOrcadBuildHashCommand(
  host: RemoteHostPlatform,
  remoteInstallDir: string
): string {
  if (isWindowsRemoteHost(host)) {
    return orcadWindowsSlotOpCommand(host, remoteInstallDir, 'build-hash', [
      joinRemotePath(host, remoteInstallDir, ORCAD_LAUNCHER_FILENAME)
    ])
  }
  const standalonePath = quotePosixShell(joinRemotePath(host, remoteInstallDir, 'orcad'))
  const path = quotePosixShell(joinRemotePath(host, remoteInstallDir, ORCAD_LAUNCHER_FILENAME))
  // GNU/BusyBox provide sha256sum, macOS shasum; both print the digest first.
  return [
    `if [ -f ${standalonePath} ] && [ -r ${standalonePath} ]; then orca_target=${standalonePath};`,
    `elif [ -f ${path} ] && [ -r ${path} ]; then orca_target=${path}; else exit 1; fi;`,
    `orca_hash=$(if command -v sha256sum >/dev/null 2>&1; then sha256sum "$orca_target" | awk '{print $1}';`,
    `elif command -v shasum >/dev/null 2>&1; then shasum -a 256 "$orca_target" | awk '{print $1}'; fi);`,
    `case "$orca_hash" in [0-9a-fA-F][0-9a-fA-F]*) printf '%s %.16s\\n' ${quotePosixShell(BUILD_HASH_MARKER)} "$orca_hash";; esac`
  ].join(' ')
}
