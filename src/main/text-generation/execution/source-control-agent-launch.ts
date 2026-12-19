import { wslClaudeRefreshCommand } from './wsl-claude-refresh-command'
import { refreshLockForLaunch } from '../../claude-accounts/runtime-auth/claude-refresh-lock'
import { isAbsolute } from 'node:path'
import { wslDistroForCommand } from '../../../shared/file-access/wsl-paths'
import { spawnProcess } from '@orca/process-host'
import {
  withCliRuntimeOnPath,
  resolveCliCommand
} from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import { ORCA_AGENT_HOOKS_DISABLED_ENV } from '../../../shared/agent-hook-listener/transport/agent-hook-suppression-env'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { wslAwareSpawn } from '../../git/command-runner/host-routing/wsl-aware-spawn'
import { AGENT_PANE_HOOK_ENV_KEYS } from '../../ipc/pty/host-env/spawn-env-keys'
import { processEnvWithoutAgentSession } from '../../../shared/agent-launch/startup/parent-agent-session-env'
import {
  nativeAgentLookupOptions,
  spawnSupervisedAgent
} from './source-control-supervised-agent-spawn'
import { resolveGuestNativeProgramAsync } from '../../wsl/filesystem/wsl-guest-windows-drive-path'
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

/** The executable a native spawn of `input.binary` would run, found off the main thread; null when
 *  there is none. Windows also accepts Store aliases, which process-host's PATH walk launches. */
export async function findSourceControlAgentBinary(
  input: Pick<SourceControlAgentSpawnInput, 'binary' | 'cwd' | 'env' | 'useCwdForNative'> & {
    signal?: AbortSignal
  }
): Promise<string | null> {
  const found = await resolveGuestNativeProgramAsync(input.binary, {
    ...nativeAgentLookupOptions(input, input.env ?? processEnvWithoutAgentSession()),
    signal: input.signal
  })
  return found !== null && isAbsolute(found) ? found : null
}

export const spawnSourceControlAgent: SpawnSourceControlAgent = (input) => {
  const wslDistro = input.preparation
    ? wslDistroForCommand(input.cwd, input.wslDistro)
    : input.wslDistro
  // Background agents cannot report hooks against the terminal that launched Orca.
  const spawnEnv = { ...(input.env ?? processEnvWithoutAgentSession()) }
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
    const launcherEnv = buildWslLauncherEnv(spawnEnv)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: WSL spawn pipes both output streams and supplies the configured stdin stream.
    const child = wslAwareSpawn(
      assignments.length ? '/usr/bin/env' : input.binary,
      assignments.length ? [...assignments, input.binary, ...input.args] : input.args,
      {
        cwd: input.cwd,
        env: launcherEnv,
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
    if (input.agentId === 'claude' || (!input.agentId && /(?:^|\/)claude$/.test(input.binary))) {
      const wslShellCommand = wslClaudeRefreshCommand(commandEntries)
      const claudeRefreshLock = (signal: AbortSignal): Promise<void> =>
        new Promise((resolve) => {
          const probe = wslAwareSpawn('/bin/sh', [], {
            cwd: input.cwd,
            env: launcherEnv,
            wslDistro,
            useWslLoginShell: true,
            wslShellCommand,
            stdio: 'ignore',
            signal
          })
          probe.once('error', () => resolve())
          probe.once('exit', () => resolve())
        })
      Object.assign(child, { claudeRefreshLock })
    }
    return child
  }
  const child =
    process.platform === 'win32'
      ? spawnWindowsAgent(input, spawnEnv)
      : spawnSupervisedAgent(input, spawnEnv)
  if (process.platform === 'win32') {
    const cwd = (input.useCwdForNative && input.cwd) || process.cwd()
    Object.assign(child, refreshLockForLaunch(input.binary, spawnEnv, cwd, input.agentId))
  }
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
  return spawnProcess({
    program: resolvedBinary,
    args: input.args,
    env: withCliRuntimeOnPath(resolvedBinary, spawnEnv),
    ...(input.useCwdForNative ? { cwd: input.cwd } : {})
  })
}
