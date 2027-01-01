import { isAbsolute } from 'node:path'
import { errnoCodeOrUnknown } from '#shared/errors/errno-code'
import { wslDistroForCommand } from '../../../shared/file-access/wsl-paths'
import { spawnProcess } from '@orca/process-host'
import { resolveWindowsPathExecutableIfPresentAsync } from '@orca/process-host/windows-path-executable'
import {
  withCliRuntimeOnPath,
  resolveCliCommand
} from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import { boundWindowsPathEnv } from '../../../shared/shell/launch/windows-path-budget'
import { ORCA_AGENT_HOOKS_DISABLED_ENV } from '../../../shared/agent-hook-listener/transport/agent-hook-suppression-env'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { wslAwareSpawn } from '../../git/command-runner/host-routing/wsl-aware-spawn'
import { AGENT_PANE_HOOK_ENV_KEYS } from '../../pty/host-env/spawn-env-keys'
import { processEnvWithoutAgentSession } from '../../../shared/agent-launch/startup/parent-agent-session-env'
import { inheritWindowsDiscoveryPath } from '../../pty/environment/windows-app-path'
import {
  nativeAgentLookupOptions,
  spawnSupervisedAgent
} from './source-control-supervised-agent-spawn'
import { resolveGuestNativeProgramAsync } from '../../wsl/filesystem/wsl-guest-windows-drive-path'
import { WindowsKillOnCloseJob } from '../../windows/windows-kill-on-close-job'
import type {
  SourceControlAgentSpawnInput,
  SpawnedSourceControlAgentProcess,
  SpawnSourceControlAgent
} from '../source-control-text-generation-types'

const WSL_LAUNCHER_ENV_KEYS = [
  'ComSpec',
  'COMSPEC',
  'Path',
  'PATH',
  'PATHEXT',
  'SystemRoot',
  'TEMP',
  'TMP',
  'WINDIR'
] as const

const BACKGROUND_HOOK_ENV_KEYS = new Set<string>([
  ...AGENT_PANE_HOOK_ENV_KEYS,
  ORCA_AGENT_HOOKS_DISABLED_ENV
])

function buildWslLauncherEnv(explicitEnv: NodeJS.ProcessEnv | undefined): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const key of WSL_LAUNCHER_ENV_KEYS) {
    const value = process.env[key]
    if (value !== undefined) {
      env[key] = value
    }
  }
  for (const [key, value] of Object.entries(explicitEnv ?? {})) {
    if (value !== undefined && value !== process.env[key]) {
      env[key] = value
    }
  }
  return env
}

type AgentLookupInput = Pick<
  SourceControlAgentSpawnInput,
  'binary' | 'cwd' | 'env' | 'useCwdForNative'
> & { signal?: AbortSignal }

function agentLookupEnv(env: NodeJS.ProcessEnv | undefined): NodeJS.ProcessEnv {
  if (env) {
    return env
  }
  const sourceEnv = processEnvWithoutAgentSession()
  inheritWindowsDiscoveryPath(process.env, sourceEnv)
  return sourceEnv
}

/** The executable a native spawn of `input.binary` would run, found off the main thread; null when
 *  there is none. Windows also accepts Store aliases, which process-host's PATH walk launches. */
export async function findSourceControlAgentBinary(
  input: AgentLookupInput
): Promise<string | null> {
  const found = await resolveGuestNativeProgramAsync(input.binary, {
    ...nativeAgentLookupOptions(input, agentLookupEnv(input.env)),
    signal: input.signal
  })
  return found !== null && isAbsolute(found) ? found : null
}

/** The native spawn's own lookup, off the main thread; null when the spawn would find nothing. A
 *  hit under a relative PATH entry keeps the bare name, which the spawn resolves itself. */
export async function resolveSourceControlAgentProgram(
  input: AgentLookupInput
): Promise<string | null> {
  const env = agentLookupEnv(input.env)
  const found = await resolveGuestNativeProgramAsync(input.binary, {
    ...nativeAgentLookupOptions(input, env),
    // Keep the spawn's own precedence: a Store alias must not shadow a CLI later on PATH.
    skipWindowsAppExecutionAliases: true,
    signal: input.signal
  })
  if (found !== null && found !== input.binary) {
    return isAbsolute(found) ? found : input.binary
  }
  // process-host's walk is the spawn's last resort, and the one that launches Store aliases.
  return process.platform === 'win32'
    ? resolveWindowsPathExecutableIfPresentAsync(input.binary, env)
    : null
}

export const spawnSourceControlAgent: SpawnSourceControlAgent = (input) => {
  const wslDistro = input.preparation
    ? wslDistroForCommand(input.cwd, input.wslDistro)
    : input.wslDistro
  // Background agents cannot report hooks against the terminal that launched Orca.
  const sourceEnv = input.env ?? processEnvWithoutAgentSession()
  const spawnEnv = { ...sourceEnv }
  inheritWindowsDiscoveryPath(input.env ?? process.env, spawnEnv)
  for (const key of Object.keys(spawnEnv)) {
    if (BACKGROUND_HOOK_ENV_KEYS.has(process.platform === 'win32' ? key.toUpperCase() : key)) {
      delete spawnEnv[key]
    }
  }
  spawnEnv[ORCA_AGENT_HOOKS_DISABLED_ENV] = '1'
  if (process.platform === 'win32' && wslDistro) {
    // Apply command assignments after guest login-shell setup, never to the Windows launcher.
    const commandEntries = Object.entries(input.commandEnv ?? {}).filter(
      ([key]) => !BACKGROUND_HOOK_ENV_KEYS.has(key)
    )
    // Export safe POSIX assignments in-shell so login-shell functions (e.g. `claude()`) remain callable instead of bypassing lookup via /usr/bin/env.
    const shellExportable = commandEntries.every(
      ([key, value]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && !/[\0\r\n]/.test(value)
    )
    const exportStatements = shellExportable
      ? commandEntries.map(([key, value]) => `command export ${key}=${quotePosixShell(value)}`)
      : []
    const assignments = shellExportable
      ? []
      : commandEntries.map(([key, value]) => `${key}=${value}`)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: WSL spawn pipes both output streams and supplies the configured stdin stream.
    return wslAwareSpawn(
      assignments.length ? '/usr/bin/env' : input.binary,
      assignments.length ? [...assignments, input.binary, ...input.args] : input.args,
      {
        cwd: input.cwd,
        env: buildWslLauncherEnv(spawnEnv),
        stdio: [input.stdinMode, 'pipe', 'pipe'],
        windowsHide: true,
        wslDistro,
        useWslLoginShell: true,
        literalArgIndices: input.literalArgIndices?.map(
          (index) => index + (assignments.length ? assignments.length + 1 : 0)
        ),
        // Profiles may restore pane identity; clear it in the guest before invoking the agent.
        wslShellCommand: [
          `command unset ${AGENT_PANE_HOOK_ENV_KEYS.join(' ')}`,
          `command export ${ORCA_AGENT_HOOKS_DISABLED_ENV}=1`,
          ...exportStatements,
          quotePosixShell(assignments.length ? '/usr/bin/env' : input.binary)
        ].join(' && '),
        ...(input.preparation ? { preparation: input.preparation } : {})
      }
    ) as SpawnedSourceControlAgentProcess
  }
  const child =
    process.platform === 'win32'
      ? spawnWindowsAgent(input, spawnEnv)
      : spawnSupervisedAgent(input, spawnEnv)
  if (input.stdinMode === 'ignore') {
    child.stdin?.on?.('error', () => {})
    child.stdin?.end()
  }
  return child
}

function spawnWindowsAgent(
  input: SourceControlAgentSpawnInput,
  spawnEnv: NodeJS.ProcessEnv
): SpawnedSourceControlAgentProcess {
  // An absolute path is already resolved, so skip the sync PATH walk on the main thread.
  const resolvedBinary = isAbsolute(input.binary)
    ? input.binary
    : resolveCliCommand(input.binary, nativeAgentLookupOptions(input, spawnEnv))
  // #28768: let process-host resolve npm shims as node + script so multiline argv survives.
  const childEnv = withCliRuntimeOnPath(resolvedBinary, spawnEnv)
  boundWindowsPathEnv(childEnv)
  const spec = {
    program: resolvedBinary,
    args: input.args,
    env: childEnv,
    ...(input.useCwdForNative ? { cwd: input.cwd } : {})
  }
  const job = input.mayStartLastingProcess ? null : WindowsKillOnCloseJob.create()
  if (!job) {
    return spawnProcess(spec)
  }
  let child: SpawnedSourceControlAgentProcess
  try {
    try {
      child = job.spawnContained(spec)
    } catch (error) {
      if (errnoCodeOrUnknown(error) === 'ENOENT') {
        throw error
      }
      child = job.spawn(spec)
    }
  } catch (error) {
    job.terminate()
    throw error
  }
  // Terminate the job on root exit too so orphaned grandchildren cannot survive and pin the cwd.
  const terminateJob = (): void => {
    job.terminate()
  }
  child.once('exit', terminateJob)
  child.once('close', terminateJob)
  child.once('error', terminateJob)
  const originalKill = child.kill.bind(child)
  child.kill = (signal?: NodeJS.Signals | number): boolean => {
    if (signal === 0) {
      return originalKill(signal)
    }
    const rootKilled = originalKill(signal)
    return job.terminate() || rootKilled
  }
  // A root assigned after it started may have children outside the job; those need the tree walk.
  return job.assignedBeforeRun
    ? Object.assign(child, { terminateProcessTree: () => job.terminate() })
    : child
}
