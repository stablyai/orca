import { spawnProcess } from '@orca/process-host'
import type { ChildProcess } from 'node:child_process'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import { childProcessHasExited } from '@orca/process-host/process-tree-termination'
import { WINDOWS_TASKKILL_DEADLINE_MS } from '@orca/process-host/windows-tree-kill'
import { windowsTaskkillExitCode } from '../../pty/process-retirement/windows-process-tree-kill'

/** Spawn seam for tests; production always goes through the hardened spawnProcess wrapper. */
export type CodexAppServerSpawn = (
  program: string,
  args: string[],
  options: Record<string, unknown>
) => ChildProcess

export const spawnCodexAppServerProcess: CodexAppServerSpawn = (program, args, options) =>
  spawnProcess({ program, args, ...options } as ProcessSpec)

export function killCodexAppServerProcessTree(
  child: Pick<ChildProcess, 'pid' | 'kill' | 'exitCode' | 'signalCode'>,
  options: {
    platform?: NodeJS.Platform
    spawnImpl?: CodexAppServerSpawn
    finishTree?: () => Promise<unknown>
  } = {}
): Promise<void> | undefined {
  const platform = options.platform ?? process.platform
  const spawnImpl = options.spawnImpl ?? spawnCodexAppServerProcess
  if (platform === 'win32' && child.pid) {
    if (childProcessHasExited(child)) {
      child.kill('SIGKILL')
      return undefined
    }
    return windowsTaskkillExitCode(child.pid, {
      site: 'codex-app-server-session-deadline',
      timeoutMs: WINDOWS_TASKKILL_DEADLINE_MS
    }).then(async (code) => {
      if (code === 0) {
        return
      }
      if (code !== null && options.finishTree && !childProcessHasExited(child)) {
        await options.finishTree()
      } else {
        child.kill('SIGKILL')
      }
    })
  }
  if (child.pid) {
    try {
      // Reap package-manager shim descendants before signalling their wrapper.
      const descendants = spawnImpl('pkill', ['-KILL', '-P', String(child.pid)], {
        stdio: 'ignore'
      })
      // Missing pkill emits an async error that must not crash the main process.
      descendants.on('error', () => undefined)
      descendants.unref()
    } catch {
      // The direct kill below remains the fallback when pkill is unavailable.
    }
  }
  child.kill('SIGKILL')
  return undefined
}
