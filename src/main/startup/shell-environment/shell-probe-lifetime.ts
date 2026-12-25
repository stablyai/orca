import { delimiter } from 'node:path'
/** A detached login-shell probe gets no terminal signals, so its owner ends it: on timeout and when the owner exits. */
import type { ChildProcess } from 'node:child_process'
import { signalProcessTree } from '@orca/process-host/process-tree-termination'
import type { WorkerThreadChildProcess } from '../../worker-thread-child-process/worker-thread-child-stdin'
import { windowsDiscovery } from '../../worker-thread-child-process/windows-discovery'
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
}

// No signal listeners: one would replace Electron's graceful signal quit, and every owner turns INT/TERM into an exit.
export function bindShellProbeLifetime(
  child: ChildProcess | WorkerThreadChildProcess
): ShellProbeLifetime {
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
      release: () => {}
    }
  }
  process.once('exit', kill)
  return { kill, release: () => process.off('exit', kill) }
}

/** Shell PATH order first, then Orca's own entries the shell lacks, so nothing reachable before goes missing. */
export function keepOrcaPathEntries(
  captured: NodeJS.ProcessEnv,
  orcaEnv: NodeJS.ProcessEnv
): NodeJS.ProcessEnv {
  const segments = [captured.PATH, orcaEnv.PATH].flatMap((value) => value?.split(delimiter) ?? [])
  return { ...captured, PATH: [...new Set(segments.filter(Boolean))].join(delimiter) }
}
