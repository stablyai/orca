import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import type { NodeRuntimeTarget } from '../../../shared/node-runtime/node-runtime-pin'
import { orcadAgentBrowserNativeName } from '../../../shared/remote-runtime/orcad-distribution/orcad-agent-browser-name'
import {
  isOrcadExecutableArtifact,
  orcadArtifactFilenames
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { orcadStandaloneArtifactFilenames } from '../../../shared/remote-runtime/orcad-distribution/orcad-standalone-artifacts'
import { orcadStandaloneExecutable } from '../../../shared/remote-runtime/orcad-distribution/orcad-standalone-executable'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import {
  joinRemotePath,
  remoteDirname,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'
import type { RemoteInstallTransport } from './remote-install-transport'
import type { RemoteInstallModel } from './remote-install-model'
import { probeRemoteInstallCompleteCommands } from './remote-install-completeness-command'
import {
  localInstallGateFile,
  lockLocalInstallDescriptor,
  lockLocalInstallGate
} from './remote-install-local-gate'
import { openPosixLockDescriptor } from './posix-lock-descriptor'

export const ORCAD_LOCAL_UPLOAD_DIR = '.local-uploads'

export type OrcadLocalInstallOptions = {
  /** Verified-tarball identity and completeness can differ from the running build. */
  bundledNodeExecutablePath?: string
  expectedNodeSha256?: string
  expectedNodeVersion?: string
  requiredArtifacts?: readonly string[]
  /** Tar extraction already preserved POSIX modes. */
  skipExecutableChmod?: boolean
}

export async function clearLocalInstallMarker(
  conn: RemoteInstallTransport,
  host: RemoteHostPlatform,
  sourceDir: string,
  destinationDir: string,
  marker: string,
  signal?: AbortSignal
): Promise<void> {
  const sourceMarker = await lstat(join(sourceDir, marker)).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') {
        throw error
      }
    }
  )
  if (sourceMarker) {
    throw new Error(`The local Orca bundle already contains ${marker}.`)
  }
  // A slot with missing artifacts may still have a marker from an earlier install.
  const staleMarker = joinRemotePath(host, destinationDir, marker)
  await execCommand(
    conn,
    [
      `rm -f -- ${quotePosixShell(staleMarker)} || exit 1;`,
      sweepLocalInstallStagesCommand(host, destinationDir),
      `mkdir -p -m 700 -- ${localUploadsPath(host, destinationDir)}`
    ].join(' '),
    { signal }
  )
}

function localUploadsPath(host: RemoteHostPlatform, slot: string): string {
  return quotePosixShell(joinRemotePath(host, remoteDirname(slot, host), ORCAD_LOCAL_UPLOAD_DIR))
}

// The publication gate has drained commands from retired stages and excludes lease reservation.
function sweepLocalInstallStagesCommand(host: RemoteHostPlatform, slot: string): string {
  const uploads = localUploadsPath(host, slot)
  const lockError = `printf 'Could not lock local Orca upload owner %s.\\n' "$owner" >&2; exit 1`
  return [
    `for retired in ${quotePosixShell(slot)}/.local-upload-*.retired; do`,
    '[ -f "$retired" ] || continue;',
    'rm -rf -- "${retired%.retired}" && rm -f -- "$retired" || exit 1; done;',
    `[ ! -L ${uploads} ] || exit 1;`,
    `for owner in ${uploads}/.local-upload-*.owner; do`,
    '[ -f "$owner" ] && [ ! -L "$owner" ] || continue;',
    `( ${openPosixLockDescriptor(9, '<>', '"$owner"', false)} || { ${lockError}; };`,
    lockLocalInstallDescriptor(9, lockError, 'exit 0', false),
    'rm -rf -- "${owner%.owner}" && rm -f -- "$owner" ) || exit 1; done;'
  ].join(' ')
}

export async function sweepReusedLocalInstall(
  conn: RemoteInstallTransport,
  host: RemoteHostPlatform,
  slot: string,
  signal?: AbortSignal
): Promise<void> {
  const gate = localInstallGateFile(host, slot)
  await execCommand(
    conn,
    `[ -f ${gate} ] || exit 0; ${lockLocalInstallGate(gate, undefined, 'publication')} ${sweepLocalInstallStagesCommand(host, slot)}`,
    { signal }
  )
}

export async function verifyLocalInstallArtifacts(
  conn: RemoteInstallTransport,
  host: RemoteHostPlatform,
  directory: string,
  model: RemoteInstallModel,
  signal?: AbortSignal
): Promise<void> {
  for (const command of probeRemoteInstallCompleteCommands(
    host,
    directory,
    model.requiredArtifacts(host)
  )) {
    const result = await execCommand(conn, command, { signal })
    if (result.trim() !== 'OK') {
      throw new Error(`The installed Orca bundle at ${directory} is missing required artifacts.`)
    }
  }
}

export function executablePermissionsCommand(
  host: RemoteHostPlatform,
  directory: string,
  target: NodeRuntimeTarget,
  standalone = false
): string {
  const browsers = new Set(
    (['glibc', 'musl'] as const).map((libc) =>
      quotePosixShell(
        joinRemotePath(host, directory, orcadAgentBrowserNativeName(host.os, host.arch, libc))
      )
    )
  )
  if (standalone) {
    const standaloneBin = joinRemotePath(host, directory, orcadStandaloneExecutable(target))
    const requiredStandalone = orcadStandaloneArtifactFilenames(target, [])
      .filter(isOrcadExecutableArtifact)
      .map((artifact) => quotePosixShell(joinRemotePath(host, directory, ...artifact.split('/'))))
    const allRequired = [...new Set([quotePosixShell(standaloneBin), ...requiredStandalone])]
    return (
      `chmod 755 ${allRequired.join(' ')} && ` +
      `for executable in ${[...browsers].join(' ')}; do ` +
      'if [ -f "$executable" ]; then chmod 755 "$executable" || exit $?; fi; done'
    )
  }
  const required = orcadArtifactFilenames(target, [])
    .filter(isOrcadExecutableArtifact)
    .map((artifact) => joinRemotePath(host, directory, ...artifact.split('/')))
  // Restore executable modes lost by SFTP; absent optional browser binaries remain supported.
  return (
    `chmod 755 ${required.map(quotePosixShell).join(' ')} && ` +
    `for executable in ${[...browsers].join(' ')}; do ` +
    'if [ -f "$executable" ]; then chmod 755 "$executable" || exit $?; fi; done'
  )
}
