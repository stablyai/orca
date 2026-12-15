import { isAbsolute } from 'node:path'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import { resolveCliCommandAsync } from '../../../shared/shell/command-resolution/node-cli-command-async-resolution'
import { pathEnvRelativeTo } from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import { managedAgentCommandFor } from '../../managed-agent-cli/managed-agent-cli-registry'
import { AgentSessionPreSpawnError } from '../agent-session-wire/providers/structured-agent-session-adapter-errors'

export async function isSpawnCommandAbsent(
  program: string,
  pathEnv: string | undefined,
  cwd: string,
  signal?: AbortSignal,
  env?: NodeJS.ProcessEnv
): Promise<boolean> {
  const pathKey = Object.keys(process.env).find((k) => k.toLowerCase() === 'path') ?? 'PATH'
  const shimEnv =
    env ?? (pathEnv !== undefined ? { ...process.env, [pathKey]: pathEnv } : process.env)
  if (/[\\/]/.test(program)) {
    return (
      isAbsolute(program) &&
      (await resolveActiveLaunchCommand(program, shimEnv, () => cwd, false, signal)) === null
    )
  }
  const { isActiveVersionManagerShimCandidate } =
    await import('../../../shared/shell/command-resolution/version-manager-shims.js')
  // The bare spawn runs the first PATH hit, so an inactive shim there makes it absent.
  const found = await resolveCliCommandAsync(program, {
    pathEnv: pathEnvRelativeTo(pathEnv, cwd),
    installDirAllowed: () => false,
    ...(signal ? { signal } : {})
  })
  return (
    !isAbsolute(found) ||
    !(await isActiveVersionManagerShimCandidate(found, { env: shimEnv, cwd, signal }))
  )
}

export async function resolveActiveLaunchCommand(
  command: string,
  env: NodeJS.ProcessEnv | undefined,
  cwd: (() => Promise<string> | string) | undefined,
  allowFallbackSearch: boolean,
  signal?: AbortSignal
): Promise<string | null> {
  if (!isAbsolute(command)) {
    return command
  }
  const resolvedCwd = cwd
    ? await waitForPromiseWithSignal(Promise.resolve(cwd()), signal)
    : undefined
  const { resolveActiveAgentCommandCandidate } =
    await import('../../../shared/shell/command-resolution/version-manager-shims.js')
  const {
    isUnderWindowsDriveMount,
    readGuestWindowsDriveMountsAsync,
    withoutWindowsDriveMountDirs
  } = await import('../../wsl/filesystem/wsl-guest-windows-drive-path.js')
  const guestMounts = await readGuestWindowsDriveMountsAsync()
  const wslOpts =
    guestMounts.length > 0
      ? {
          pathEnv: withoutWindowsDriveMountDirs(
            env?.PATH ?? env?.Path ?? process.env.PATH ?? '',
            guestMounts
          ),
          installDirAllowed: (dir: string) => !isUnderWindowsDriveMount(dir, guestMounts)
        }
      : {}
  return resolveActiveAgentCommandCandidate(command, {
    env,
    cwd: resolvedCwd,
    signal,
    allowFallbackSearch,
    ...wslOpts
  })
}

export async function validateActiveLaunchProgram<
  T extends {
    command: string
    configuredProgram?: string
    configuredPinned?: boolean
    kept?: string
  }
>(
  resolved: T,
  env: NodeJS.ProcessEnv | undefined,
  cwd: (() => Promise<string> | string) | undefined,
  agent: TuiAgent | undefined,
  signal?: AbortSignal
): Promise<T> {
  if (resolved.kept === 'only') {
    return resolved
  }
  const active = await resolveActiveLaunchCommand(
    resolved.command,
    env,
    cwd,
    // Like a shell, a bare Command name keeps searching PATH; only a literal path is pinned.
    !resolved.configuredPinned,
    signal
  )
  if (active !== null) {
    return active === resolved.command ? resolved : { ...resolved, command: active }
  }
  const managed = !resolved.configuredProgram && agent ? managedAgentCommandFor(agent) : null
  if (managed) {
    return { ...resolved, command: managed }
  }
  if (resolved.kept === 'running') {
    return { ...resolved, kept: 'only' }
  }
  const isOverride = Boolean(resolved.configuredProgram)
  throw new AgentSessionPreSpawnError(
    isOverride
      ? `the ${agent ?? 'agent'} Command setting is not a runnable program`
      : `${agent ?? resolved.command} is not active in the current environment`,
    { reason: isOverride ? 'agentCommandNotRunnable' : 'cliMissing' }
  )
}
