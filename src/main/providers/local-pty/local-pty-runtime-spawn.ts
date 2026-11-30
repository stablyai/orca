import { dropInheritedNiceBoost } from '@orca/process-host/native-process-spawn'
import { assertWslDistroAllowed } from '@orca/process-host/wsl-distro-allowlist'
import type * as pty from 'node-pty'
import {
  spawnPtyExecutable,
  spawnShellWithFallback,
  type PtyExecutableSpawnParams,
  type ShellSpawnParams,
  type ShellSpawnResult
} from './local-pty-executable-spawn'
import { reportNodePtyLoadFailure } from '../pty/node-pty-load-failure'

type LocalPtySpawn = (
  params: Omit<ShellSpawnParams, 'ptySpawn'> & { signal?: AbortSignal }
) => ShellSpawnResult | Promise<ShellSpawnResult>

async function loadPtySpawn(): Promise<typeof pty.spawn> {
  const nodePty = await import('node-pty').catch((error: unknown) => {
    reportNodePtyLoadFailure(error)
    throw error
  })
  return (file, args, options) => {
    assertWslDistroAllowed(file, args)
    const spawned = nodePty.spawn(file, args, options)
    // Linux-only; see native-pty-spawn.ts (#51055).
    if (process.platform === 'linux') {
      dropInheritedNiceBoost(spawned.pid)
    }
    return spawned
  }
}

/** Degraded daemon routing loads node-pty lazily, as the daemon does. */
export async function loadLocalPtyRuntimeSpawn(): Promise<LocalPtySpawn> {
  const ptySpawn = await loadPtySpawn()
  return (params) => spawnShellWithFallback({ ...params, ptySpawn })
}

/** One program with no shell, login wrapper or fallback shell. */
export async function loadLocalPtyProgramSpawn(): Promise<
  (params: Omit<PtyExecutableSpawnParams, 'ptySpawn'>) => pty.IPty
> {
  const ptySpawn = await loadPtySpawn()
  return (params) => spawnPtyExecutable({ ...params, ptySpawn })
}
