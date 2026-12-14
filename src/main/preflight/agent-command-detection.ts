import { homedir } from 'node:os'
import { SshHostNotServedError } from '../providers/ssh-host-not-served-error'
import { detectWslCommandsOnPath } from '../ipc/preflight/preflight-wsl-agent-detection'
import { detectCommandsInInstallDirs } from '../../shared/agent-launch/installation/local-agent-install-dir-detection'
import {
  getPreflightWslTarget,
  type PreflightRuntimeContext
} from '../ipc/preflight/preflight-runtime-target'
import {
  findCommandsOnLocalPath,
  resolveCommandOnLocalPath
} from '../ipc/command-path/command-path-resolver'
import { buildLocalPreflightEnv } from '../ipc/preflight/preflight-local-env'
import { readGuestWindowsDriveMounts } from '../wsl/filesystem/wsl-guest-windows-drive-path'
import { hasPathSeparatorToken } from '../../shared/agent-launch/installation/managed-agent-command-token'
import {
  hasVersionManagerShimDirectory,
  isActiveVersionManagerShimCandidate
} from '../../shared/shell/command-resolution/version-manager-shims'

export async function detectAgentCommandsOnHost(
  commands: readonly string[],
  options: {
    connectionId?: string | null
    context?: PreflightRuntimeContext
    useCachedPathOnly?: boolean
    cwd?: string
  } = {}
): Promise<Set<string>> {
  if (options.connectionId) {
    throw new SshHostNotServedError(options.connectionId)
  }
  const context = options.context
  const wslTarget = getPreflightWslTarget(context)
  if (wslTarget) {
    return detectWslCommandsOnPath(wslTarget, commands, { cwd: options.cwd })
  }
  const envOptions = options.useCachedPathOnly ? { useCachedWindowsPathOnly: true } : undefined
  const localEnv = buildLocalPreflightEnv(undefined, envOptions)
  const effectiveEnv = localEnv ?? process.env
  const cwd = options.cwd ?? homedir()
  const pathDirs = (effectiveEnv.PATH ?? effectiveEnv.Path ?? '')
    .split(process.platform === 'win32' ? ';' : ':')
    .filter(Boolean)
  const onPathCommands = new Set<string>()
  const blockedOnPath = new Set<string>()
  if (
    hasVersionManagerShimDirectory(pathDirs, { env: effectiveEnv }) ||
    commands.some(hasPathSeparatorToken)
  ) {
    const firstHits = new Map<string, { dirIndex: number; candidate: string }>()
    await Promise.all([
      findCommandsOnLocalPath(
        commands.filter((c) => !hasPathSeparatorToken(c)),
        {
          env: localEnv,
          cwd,
          onCandidateHit: (dirIndex, cmd, candidate) => {
            const prev = firstHits.get(cmd)
            if (!prev || dirIndex < prev.dirIndex) {
              firstHits.set(cmd, { dirIndex, candidate })
            }
          }
        }
      ),
      ...commands.filter(hasPathSeparatorToken).map(async (cmd) => {
        const resolved = await resolveCommandOnLocalPath(cmd, { env: localEnv, cwd })
        if (resolved) {
          firstHits.set(cmd, { dirIndex: -1, candidate: resolved })
        }
      })
    ])
    await Promise.all(
      [...firstHits.entries()].map(async ([cmd, { candidate }]) => {
        const target = (await isActiveVersionManagerShimCandidate(candidate, {
          env: localEnv,
          cwd
        }))
          ? onPathCommands
          : blockedOnPath
        target.add(cmd)
      })
    )
  } else {
    for (const cmd of await findCommandsOnLocalPath(commands, { env: localEnv, cwd })) {
      onPathCommands.add(cmd)
    }
  }
  // A path was already checked directly, and a blocked first PATH hit shadows fallback dirs.
  const missedCommands = commands.filter(
    (cmd) => !onPathCommands.has(cmd) && !blockedOnPath.has(cmd) && !hasPathSeparatorToken(cmd)
  )
  // Resolve cold-GUI install dirs once; use the same WSL-filtered PATH while retaining process PATH elsewhere.
  const guestMounts = readGuestWindowsDriveMounts()
  // The batch includes the fallback's PATH normalization and Windows executable names.
  const installDirCommands = await detectCommandsInInstallDirs(
    missedCommands,
    guestMounts.length > 0 ? buildLocalPreflightEnv(guestMounts, envOptions)?.PATH : undefined,
    {
      skipPathSearch: true,
      useCachedCodexAppDirs: options.useCachedPathOnly,
      env: localEnv,
      cwd
    }
  )
  const foundCommands = new Set(
    commands.filter((cmd) => onPathCommands.has(cmd) || installDirCommands.has(cmd))
  )
  return foundCommands
}
