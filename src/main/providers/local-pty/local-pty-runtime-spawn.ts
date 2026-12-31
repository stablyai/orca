import { dropInheritedNiceBoost } from '@orca/process-host/native-process-spawn'
import { assertWslDistroAllowed } from '@orca/process-host/wsl-distro-allowlist'
import { constants as fsConstants } from 'node:fs'
import { access } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type * as pty from 'node-pty'
import { isBunStandaloneRuntime } from '#shared/runtime/bun-compiled-executable'
import { TERMINAL_SPAWN_ISSUE_REQUEST } from '#shared/terminal/pty/lifecycle/terminal-spawn-error-copy'
import { errorMessage } from '#shared/errors/error-message'
import { getSharedRustPtyHostClient } from '../../pty/rust-pty-host/pty-backend'
import { trackLocalPtySpawnRetirement } from './local-pty-spawn-state'
import type { RustPtyHostClient } from '../../pty/rust-pty-host/rust-pty-host-client'
import { reportNodePtyLoadFailure } from '../pty/node-pty-load-failure'
import {
  hostReportsChildExitStatus,
  wrapShellSpawnForMacosTccAttributionAsync
} from '../shell-launch/macos/tcc-login-shell'
import { windowsAttemptEnv } from '../shell-launch/windows/shell-fallback-chain'
import { formatLocalPtyEnvironmentDiag } from '../working-directory/validation'
import {
  spawnShellWithFallback,
  type ShellSpawnParams,
  type ShellSpawnResult
} from './local-pty-executable-spawn'

const UNIX_SHELL_FALLBACKS = ['/bin/zsh', '/bin/bash', '/bin/sh'] as const

type LocalPtySpawn = (
  params: Omit<ShellSpawnParams, 'ptySpawn'> & { signal?: AbortSignal }
) => ShellSpawnResult | Promise<ShellSpawnResult>

async function isExecutableUnixShell(shellPath: string): Promise<boolean> {
  try {
    await access(shellPath, fsConstants.X_OK)
    return true
  } catch {
    return false
  }
}

async function spawnWithRustHost(
  rustHost: RustPtyHostClient,
  params: Omit<ShellSpawnParams, 'ptySpawn'> & { signal?: AbortSignal }
): Promise<ShellSpawnResult> {
  const {
    shellPath,
    shellArgs,
    cols,
    rows,
    cwd,
    env,
    getShellReadyConfig,
    onBeforeFallbackSpawn,
    signal
  } = params
  signal?.throwIfAborted()
  const launchOne = async (
    file: string,
    args: string[],
    spawnCwd: string,
    spawnEnv = env
  ): Promise<pty.IPty> => {
    signal?.throwIfAborted()
    assertWslDistroAllowed(file, args)
    const spawned = await rustHost
      .spawnPty(file, args, {
        name: params.termName ?? env.TERM ?? 'xterm-256color',
        cols,
        rows,
        cwd: spawnCwd,
        env: spawnEnv,
        ...(signal ? { signal } : {})
      })
      .catch(trackLocalPtySpawnRetirement)
    if (process.platform === 'linux') {
      dropInheritedNiceBoost(spawned.pid)
    }
    return spawned
  }

  let primaryError: string | null =
    process.platform !== 'win32' &&
    isAbsolute(shellPath) &&
    !(await isExecutableUnixShell(shellPath))
      ? `Shell "${shellPath}" is missing or not executable.`
      : null
  if (!primaryError) {
    try {
      const wrapped = await wrapShellSpawnForMacosTccAttributionAsync(shellPath, shellArgs, env)
      const proc = await launchOne(
        wrapped.file,
        wrapped.args,
        cwd,
        windowsAttemptEnv(env, params.windowsFallbackAttempts?.[0])
      )
      return {
        process: proc,
        shellPath,
        reportsChildExitStatus: hostReportsChildExitStatus(wrapped.file)
      }
    } catch (err) {
      signal?.throwIfAborted()
      primaryError = errorMessage(err)
    }
  }

  if (process.platform === 'win32' && params.windowsFallbackAttempts) {
    for (const attempt of params.windowsFallbackAttempts.slice(1)) {
      signal?.throwIfAborted()
      try {
        const proc = await launchOne(
          attempt.shellPath,
          attempt.shellArgs,
          attempt.effectiveCwd,
          windowsAttemptEnv(env, attempt)
        )
        return {
          process: proc,
          shellPath: attempt.shellPath,
          startupCommandDeliveredInShellArgs: attempt.startupCommandDeliveredInShellArgs
        }
      } catch {
        signal?.throwIfAborted()
        // Try next Windows fallback shell.
      }
    }
  }

  if (process.platform !== 'win32') {
    let preLaunchEnv = params.preLaunchEnv ?? {}
    for (const fallback of UNIX_SHELL_FALLBACKS.filter((c) => c !== shellPath)) {
      signal?.throwIfAborted()
      if (!(await isExecutableUnixShell(fallback))) {
        continue
      }
      try {
        const fallbackReady = getShellReadyConfig?.(fallback)
        env.SHELL = fallback
        onBeforeFallbackSpawn?.(env, fallback)
        for (const [key, value] of Object.entries(preLaunchEnv)) {
          if (value === undefined) {
            delete env[key]
          } else {
            env[key] = value
          }
        }
        const fallbackEnv = fallbackReady?.env ?? {}
        preLaunchEnv = Object.fromEntries(Object.keys(fallbackEnv).map((k) => [k, env[k]]))
        Object.assign(env, fallbackEnv)
        const wrapped = await wrapShellSpawnForMacosTccAttributionAsync(
          fallback,
          fallbackReady?.args ?? ['-l'],
          env
        )
        const proc = await launchOne(wrapped.file, wrapped.args, cwd)
        return {
          process: proc,
          shellPath: fallback,
          reportsChildExitStatus: hostReportsChildExitStatus(wrapped.file)
        }
      } catch {
        signal?.throwIfAborted()
        // Try next Unix fallback shell.
      }
    }
  }

  const diag = formatLocalPtyEnvironmentDiag({ shell: shellPath, cwd })
  throw new Error(
    `Failed to spawn shell "${shellPath}": ${primaryError ?? 'unknown error'} (${diag}). ${TERMINAL_SPAWN_ISSUE_REQUEST}`
  )
}

declare const __ORCA_BUN_AOT__: boolean | undefined

/** Degraded daemon routing uses the thin Rust PTY bridge when available, avoiding node-pty under Bun. */
export async function loadLocalPtyRuntimeSpawn(): Promise<LocalPtySpawn> {
  const rustHost = await getSharedRustPtyHostClient()
  if (rustHost) {
    return (params) => spawnWithRustHost(rustHost, params)
  }
  if ((typeof __ORCA_BUN_AOT__ === 'boolean' && __ORCA_BUN_AOT__) || isBunStandaloneRuntime()) {
    throw new Error('orca-terminal-host binary is missing or failed to start under standalone Bun')
  }
  const nodePty = await import('node-pty').catch((error: unknown) => {
    reportNodePtyLoadFailure(error)
    throw error
  })
  const ptySpawn: typeof pty.spawn = (file, args, options) => {
    assertWslDistroAllowed(file, args)
    const spawned = nodePty.spawn(file, args, options)
    // Linux-only; see native-pty-spawn.ts (#51055).
    if (process.platform === 'linux') {
      dropInheritedNiceBoost(spawned.pid)
    }
    return spawned
  }
  return (params) => spawnShellWithFallback({ ...params, ptySpawn })
}
