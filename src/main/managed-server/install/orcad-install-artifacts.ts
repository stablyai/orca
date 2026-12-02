import type { NodeRuntimeTarget } from '../../../shared/node-runtime/node-runtime-pin'
import { orcadAgentBrowserNativeName } from '../../../shared/remote-runtime/orcad-distribution/orcad-agent-browser-name'
import {
  isOrcadExecutableArtifact,
  orcadArtifactFilenames
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { orcadStandaloneExecutable } from '../../../shared/remote-runtime/orcad-distribution/orcad-standalone-executable'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { joinRemotePath, type RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

export type OrcadLocalInstallOptions = {
  /** Verified-tarball identity and completeness can differ from the running build. */
  bundledNodeExecutablePath?: string
  expectedNodeSha256?: string
  expectedNodeVersion?: string
  requiredArtifacts?: readonly string[]
  /** Tar extraction already preserved POSIX modes. */
  skipExecutableChmod?: boolean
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
    const optionalExecutables = [
      ...orcadArtifactFilenames(target, [])
        .filter((artifact) => isOrcadExecutableArtifact(artifact) && !artifact.includes('node-pty'))
        .map((artifact) =>
          quotePosixShell(joinRemotePath(host, directory, ...artifact.split('/')))
        ),
      ...browsers
    ]
    return (
      `chmod 755 ${quotePosixShell(standaloneBin)} && ` +
      `for executable in ${optionalExecutables.join(' ')}; do ` +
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
