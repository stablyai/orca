import { delimiter } from 'node:path'
/** A detached login-shell probe gets no terminal signals, so its owner ends it: on timeout and when the owner exits. */
import type { ChildProcess } from 'node:child_process'
import { signalProcessTree } from '@orca/process-host/process-tree-termination'
import type { WorkerThreadChildProcess } from '../worker-thread-child-process/worker-thread-child-stdin'
import { windowsDiscovery } from '../worker-thread-child-process/windows-discovery'
import { spawnProcess } from '@orca/process-host'

export function spawnShellProbe(
  program: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  detached: boolean,
  pathOnly = false
) {
  const spec = { program, args, env }
  if (windowsDiscovery) {
    return windowsDiscovery.spawnShell(spec)
  }
  if (pathOnly) {
    return spawnProcess({ ...spec, detached, stdio: ['ignore', 'pipe', 'ignore'] })
  }
  const child = spawnProcess({ ...spec, detached })
  child.stdin.on('error', () => {})
  child.stderr.on('error', () => {})
  child.stdin.end()
  child.stderr.resume()
  return child
}

export type ShellProbeLifetime = {
  /** SIGKILL the probe and everything its rc started, even once the shell itself has exited. */
  kill: () => void
  /** The probe is settled: stop guarding it at owner exit, so daemons its rc started live on. */
  release: () => void
  /** Neither the probe nor its pipes keep this process running. */
  unref: () => void
}

function groupExists(pid: number | undefined): boolean {
  if (!pid) {
    return false
  }
  try {
    process.kill(-pid, 0)
    return true
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'EPERM'
  }
}

// No signal listeners: one would replace Electron's graceful signal quit, and every owner turns INT/TERM into an exit.
export function bindShellProbeLifetime(
  child: ChildProcess | WorkerThreadChildProcess
): ShellProbeLifetime {
  const unref = (): void => {
    for (const handle of [child, child.stdin, child.stdout, child.stderr]) {
      if (handle && 'unref' in handle && typeof handle.unref === 'function') {
        handle.unref()
      }
    }
  }
  let groupGone = false
  const kill = (): void => {
    if ('discardOutput' in child || process.platform === 'win32') {
      // Windows probes stay attached, and a tree kill would spawn taskkill from an exit hook.
      try {
        child.kill('SIGKILL')
      } catch {
        // Already exited.
      }
      return
    }
    // Nothing outlived the shell: its pid may be another program's by now.
    if (groupGone) {
      return
    }
    // The probe's own group holds its rc's jobs (job control starts after the rc) and outlives the shell.
    void signalProcessTree(child, 'SIGKILL')
  }
  if ('discardOutput' in child) {
    return {
      kill: () => {
        child.cancelPendingSpawn()
        child.discardOutput()
        kill()
      },
      release: () => {},
      unref
    }
  }
  if (process.platform !== 'win32') {
    child.once('exit', () => {
      groupGone = !groupExists(child.pid)
    })
  }
  process.once('exit', kill)
  return { kill, release: () => process.off('exit', kill), unref }
}

/** Shell PATH order first, then Orca's own entries the shell lacks, so nothing reachable before goes missing. */
export function keepOrcaPathEntries(
  captured: NodeJS.ProcessEnv,
  orcaEnv: NodeJS.ProcessEnv
): NodeJS.ProcessEnv {
  const segments = [captured.PATH, orcaEnv.PATH].flatMap((value) => value?.split(delimiter) ?? [])
  return { ...captured, PATH: [...new Set(segments.filter(Boolean))].join(delimiter) }
}
