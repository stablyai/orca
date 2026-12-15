import { homedir } from 'node:os'
import { SshHostNotServedError } from '../providers/ssh-host-not-served-error'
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
    const { detectWslCommandsOnPath } =
      await import('../ipc/preflight/preflight-wsl-agent-detection.js')
    return detectWslCommandsOnPath(wslTarget, commands, { cwd: options.cwd })
  }
  const envOptions = options.useCachedPathOnly ? { useCachedWindowsPathOnly: true } : undefined
  const isWin = process.platform === 'win32'
  const localEnv = buildLocalPreflightEnv(undefined, envOptions)
  const effectiveEnv = localEnv ?? process.env
  const cwd = options.cwd ?? homedir()
  const shims = await import('../../shared/shell/command-resolution/version-manager-shims.js')
  const rawPath = shims.readEnvValue(effectiveEnv, 'PATH', isWin) ?? ''
  const pathDirs = rawPath.split(isWin ? ';' : ':').flatMap((d) => [d, d.trim()])
  let onPathCommands = new Set<string>()
  const isExplicitPath = (c: string) => (isWin ? hasPathSeparatorToken(c) : c.includes('/'))
  const hasShimDir = shims.hasVersionManagerShimDirectory(pathDirs, { env: effectiveEnv })
  if (hasShimDir || commands.some(isExplicitPath)) {
    const hitsByCommand = new Map<string, { dirIndex: number; candidate: string }[]>()
    const bareTokens = commands.filter((c) => !isExplicitPath(c))
    await Promise.all([
      // Without a shim dir, bare names keep the early-exit scan; only literal paths need validation.
      hasShimDir
        ? findCommandsOnLocalPath(bareTokens, {
            env: localEnv,
            cwd,
            onCandidateHit: (dirIndex, cmd, candidate) => {
              const list = hitsByCommand.get(cmd)
              if (list) {
                list.push({ dirIndex, candidate })
              } else {
                hitsByCommand.set(cmd, [{ dirIndex, candidate }])
              }
            }
          })
        : findCommandsOnLocalPath(bareTokens, { env: localEnv, cwd }).then((found) => {
            for (const cmd of found) {
              onPathCommands.add(cmd)
            }
          }),
      ...commands.filter(isExplicitPath).map(async (cmd) => {
        const resolved = await resolveCommandOnLocalPath(cmd, { env: localEnv, cwd })
        if (resolved) {
          hitsByCommand.set(cmd, [{ dirIndex: -1, candidate: resolved }])
        }
      })
    ])
    const shimOpts = { env: localEnv, cwd, useCachedOnly: Boolean(options.useCachedPathOnly) }
    await Promise.all(
      [...hitsByCommand].map(async ([cmd, hits]) => {
        hits.sort((a, b) => a.dirIndex - b.dirIndex)
        for (const { candidate } of hits) {
          if (await shims.isActiveVersionManagerShimCandidate(candidate, shimOpts)) {
            onPathCommands.add(cmd)
            break
          }
        }
      })
    )
  } else {
    onPathCommands = await findCommandsOnLocalPath(commands, { env: localEnv, cwd })
  }
  // An explicit path was checked directly; bare commands with only inactive PATH shims fall through to install dirs.
  const missedCommands = commands.filter(
    (cmd) => !onPathCommands.has(cmd) && !hasPathSeparatorToken(cmd)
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
