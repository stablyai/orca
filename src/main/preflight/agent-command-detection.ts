import { hasCachedPersistedWindowsPath } from '../pty/environment/windows-environment-path'
import { SshHostNotServedError } from '../providers/ssh-host-not-served-error'
import { detectWslCommandsOnPath } from '../ipc/preflight/preflight-wsl-agent-detection'
import {
  detectCommandsInInstallDirs,
  resolveCommandsInInstallDirs
} from '../../shared/agent-launch/installation/local-agent-install-dir-detection'
import {
  getPreflightWslTarget,
  type PreflightRuntimeContext
} from '../ipc/preflight/preflight-runtime-target'
import { findCommandsOnLocalPath } from '../command-path/command-path-resolver'
import { resolveLocalCommandPath } from '../ipc/preflight/preflight-command-exec'
import {
  buildLocalPreflightEnv,
  buildLocalPreflightEnvAsync
} from '../ipc/preflight/preflight-local-env'
import { withWindowsDiscoveryPath } from '../pty/environment/windows-app-path'
import { readGuestWindowsDriveMounts } from '../wsl/filesystem/wsl-guest-windows-drive-path'
import { hasPathSeparatorToken } from '../../shared/agent-launch/installation/managed-agent-command-token'

export async function detectAgentCommandsOnHost(
  commands: readonly string[],
  options: {
    connectionId?: string | null
    context?: PreflightRuntimeContext
    useCachedPathOnly?: boolean
  } = {}
): Promise<Set<string>> {
  if (options.connectionId) {
    throw new SshHostNotServedError(options.connectionId)
  }
  const context = options.context
  const wslTarget = getPreflightWslTarget(context)
  if (wslTarget) {
    return new Set((await detectWslCommandsOnPath(wslTarget, commands)).keys())
  }
  // Passive scans reuse even expired snapshots, but a registry change invalidates the snapshot.
  const envOptions =
    options.useCachedPathOnly && hasCachedPersistedWindowsPath()
      ? { useCachedWindowsPathOnly: true }
      : undefined
  // Bounded directory scans avoid repeated probes for missing commands (#34636).
  const onPathCommands = await findCommandsOnLocalPath(commands, {
    env: withWindowsDiscoveryPath(await buildLocalPreflightEnv(undefined, envOptions))
  })
  // A path was already checked directly; the install-dir fallback would count any absolute path as found.
  const missedCommands = commands.filter(
    (cmd) => !onPathCommands.has(cmd) && !hasPathSeparatorToken(cmd)
  )
  // Resolve cold-GUI install dirs once; use the same WSL-filtered PATH while retaining process PATH elsewhere.
  const guestMounts = readGuestWindowsDriveMounts()
  // The batch includes the fallback's PATH normalization and Windows executable names.
  const installDirCommands = await detectCommandsInInstallDirs(
    missedCommands,
    guestMounts.length > 0
      ? (await buildLocalPreflightEnv(guestMounts, envOptions))?.PATH
      : undefined,
    { skipPathSearch: true, useCachedCodexAppDirs: options.useCachedPathOnly }
  )
  const foundCommands = new Set(
    commands.filter((cmd) => onPathCommands.has(cmd) || installDirCommands.has(cmd))
  )
  return foundCommands
}

/**
 * The executable a detected command launches, in PATH order. An identity probe must run that
 * binary, not a bare name the child's PATH re-resolves; only identity-gated agents need it.
 */
export async function resolveAgentCommandPathOnHost(
  command: string,
  context?: PreflightRuntimeContext
): Promise<string | null> {
  const wslTarget = getPreflightWslTarget(context)
  if (wslTarget) {
    return (await detectWslCommandsOnPath(wslTarget, [command])).get(command) ?? null
  }
  const onPath = await resolveLocalCommandPath(command)
  if (onPath) {
    return onPath
  }
  // Same WSL-filtered PATH as detection, so the fallback cannot re-admit a /mnt/<drive> shim.
  const pathEnv =
    process.platform === 'win32' ? undefined : (await buildLocalPreflightEnvAsync())?.PATH
  return (await resolveCommandsInInstallDirs([command], pathEnv)).get(command) ?? null
}
