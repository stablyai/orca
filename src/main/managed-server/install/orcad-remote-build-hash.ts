import { ORCAD_LAUNCHER_FILENAME } from '#shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { ORCAD_BUILD_HASH_FILENAME } from '#shared/remote-runtime/orcad-distribution/orcad-build-identity'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import { isSshCommandExitError } from '../../ssh/remote-exec/remote-exec-command'
import { readOrcadRemote, type OrcadRemoteExecTarget } from './orcad-remote-runtime-control'
import { orcadWindowsSlotOpCommand } from './orcad-remote-windows-node'
import { remoteSha256Command } from './remote-sha256-command'
import { ORCAD_BUILD_HASH_MARKER as BUILD_HASH_MARKER } from '../host-state/orcad-windows-host-script'
import {
  isWindowsRemoteHost,
  joinRemotePath,
  remoteBasename,
  remoteDirname,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'

const PROGRAM_MISSING_MARKER = '__ORCAD_PROGRAM_MISSING__'

/** The host listed the server's folder, or its parent, and the program is not there or cannot be read. */
export class OrcadProgramMissingError extends Error {
  /** Set once installing it again is ruled out on this SSH connection. */
  repairRuledOut: string | null = null
  /** Set once this SSH connection will not install it again, whatever the reason. */
  repairSpent = false

  /** `nodeProgram`: a start found its Node program gone, or found files there that the repair must not or can't replace. */
  constructor(
    readonly nodeProgram: 'gone' | 'kept' | null = null,
    message = 'The Orca server program on this host is missing or cannot be read.'
  ) {
    super(message)
    this.name = 'OrcadProgramMissingError'
  }
}

export async function readRemoteOrcadBuildHash(
  target: OrcadRemoteExecTarget,
  remoteInstallDir: string
): Promise<string> {
  const output = await readOrcadRemote(
    target,
    remoteOrcadBuildHashCommand(target.host, remoteInstallDir)
  ).catch((error: unknown) => {
    throw isSshCommandExitError(error) && error.stdout.includes(PROGRAM_MISSING_MARKER)
      ? new OrcadProgramMissingError()
      : error
  })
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
  const buildHashPath = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, ORCAD_BUILD_HASH_FILENAME)
  )
  const standalonePath = quotePosixShell(joinRemotePath(host, remoteInstallDir, 'orcad'))
  const path = quotePosixShell(joinRemotePath(host, remoteInstallDir, ORCAD_LAUNCHER_FILENAME))
  // Prefer precomputed `.build-hash` for standalone Bun slots (avoids hashing a ~95 MB binary over SSH);
  // fall back to sha256sum/shasum on the launcher or standalone executable.
  return [
    `if [ -f ${standalonePath} ] && [ -r ${buildHashPath} ]; then`,
    `orca_hash=$(tr -d '\\r\\n' < ${buildHashPath});`,
    `case "$orca_hash" in [0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]) printf '%s %s\\n' ${quotePosixShell(BUILD_HASH_MARKER)} "$orca_hash"; exit 0;; esac; fi;`,
    `if [ -f ${standalonePath} ] && [ -r ${standalonePath} ]; then orca_target=${standalonePath};`,
    `elif [ -f ${path} ] && [ -r ${path} ]; then orca_target=${path};`,
    `else ${reportMissingProgram(host, remoteInstallDir)} exit 1; fi;`,
    `orca_hash=$(${remoteSha256Command('"$orca_target"')});`,
    `case "$orca_hash" in [0-9a-fA-F][0-9a-fA-F]*) printf '%s %.16s\\n' ${quotePosixShell(BUILD_HASH_MARKER)} "$orca_hash";; esac`
  ].join(' ')
}

/** Only a successful listing counts: an unreachable home or a folder without access proves nothing. */
function reportMissingProgram(host: RemoteHostPlatform, remoteInstallDir: string): string {
  const slot = quotePosixShell(remoteInstallDir)
  const base = quotePosixShell(remoteDirname(remoteInstallDir, host))
  const report = `printf '%s\\n' ${quotePosixShell(PROGRAM_MISSING_MARKER)};`
  const listed = (name: string): string => `*/${quotePosixShell(name)}/*`
  const missing = (name: string): string =>
    `case "$orca_names" in ${listed(name)}) [ -f ${slot}/${name} ] && [ ! -r ${slot}/${name} ];; esac`
  return [
    `orca_list() { orca_names=$(ls -A "$1" 2>/dev/null) && orca_names="/$(printf '%s\\n' "$orca_names" | tr '\\n' /)"; };`,
    `if orca_list ${base}; then case "$orca_names" in`,
    `${listed(remoteBasename(remoteInstallDir, host))}) if [ -d ${slot} ] && orca_list ${slot} && ${missing('orcad')} && ${missing(ORCAD_LAUNCHER_FILENAME)}; then ${report} fi;;`,
    `*) ${report}`,
    `esac; fi;`
  ].join(' ')
}
