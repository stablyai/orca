import { spawnProcess } from '@orca/process-host'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import type { ChildProcess } from 'node:child_process'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import { admitProcessTreeKill } from '@orca/process-host/process-tree-kill-gate'
import { childProcessHasExited } from '@orca/process-host/process-tree-termination'
import { setTimeout as delay } from 'node:timers/promises'
import type { ManagedProviderProcess } from '../../provider-process/managed-provider-process'
import { providerGroupAbsent } from '../../provider-process/provider-group-orphan-guard'
import { isTransientSqliteContention } from '../../sqlite/sqlite-read-failure'

/** Bound guest-side wait; indexer.sqlite continues fencing successors if the group outlives it. */
const PORTABLE_WRITER_RETIREMENT_WAIT_MS = 5_000

/** Spawn seam for tests; production always goes through the hardened spawnProcess wrapper. */
export type CodexAppServerSpawn = (
  program: string,
  args: string[],
  options: Record<string, unknown>
) => ChildProcess

export const spawnCodexAppServerProcess: CodexAppServerSpawn = (program, args, options) =>
  spawnProcess({ program, args, ...options } as ProcessSpec)

export async function waitForPortableWriterRetirement(
  managed: ManagedProviderProcess,
  resolveMissingWriterGroup?: () => number | null
): Promise<void> {
  const { child } = managed
  if (child.writerPid === undefined) {
    await managed.exitPromise
  }
  if (managed.processless || child.groupVerdict === 'exited') {
    return
  }
  const deadline = Date.now() + PORTABLE_WRITER_RETIREMENT_WAIT_MS
  let group = child.writerPid
  if (group === undefined) {
    if (!resolveMissingWriterGroup) {
      return
    }
    let resolved: number | null | undefined
    for (
      let waitMs = 50;
      resolved === undefined && Date.now() < deadline;
      waitMs = Math.min(waitMs * 2, 1_000)
    ) {
      try {
        resolved = resolveMissingWriterGroup()
      } catch (error) {
        if (!isTransientSqliteContention(error)) {
          throw error
        }
        await delay(Math.min(waitMs, Math.max(1, deadline - Date.now())))
      }
    }
    if (resolved === undefined) {
      throw new Error('WSL history indexer fence remained busy during writer retirement')
    }
    if (resolved === null) {
      return
    }
    group = resolved
  }
  for (
    let waitMs = 100;
    !providerGroupAbsent(group) && Date.now() < deadline;
    waitMs = Math.min(waitMs * 2, 1_000)
  ) {
    await delay(Math.min(waitMs, Math.max(1, deadline - Date.now())))
  }
}

export function killCodexAppServerProcessTree(
  child: Pick<ChildProcess, 'pid' | 'kill' | 'exitCode' | 'signalCode'>,
  options: { platform?: NodeJS.Platform; spawnImpl?: CodexAppServerSpawn } = {}
): void {
  const platform = options.platform ?? process.platform
  const spawnImpl = options.spawnImpl ?? spawnCodexAppServerProcess
  if (platform === 'win32' && child.pid) {
    if (
      childProcessHasExited(child) ||
      !admitProcessTreeKill({
        pid: child.pid,
        site: 'codex-app-server-session-deadline',
        scope: 'win-taskkill-tree'
      })
    ) {
      child.kill('SIGKILL')
      return
    }
    try {
      // npm launchers wrap Codex; killing only the wrapper leaves the app-server alive.
      const killer = spawnImpl(
        windowsSystem32Binary('taskkill.exe'),
        ['/pid', String(child.pid), '/t', '/f'],
        {
          stdio: 'ignore',
          windowsHide: true
        }
      )
      let fellBack = false
      const killDirectChild = (): void => {
        if (!fellBack) {
          fellBack = true
          child.kill('SIGKILL')
        }
      }
      killer.on('error', killDirectChild)
      killer.on('exit', (code) => {
        if (code !== 0) {
          killDirectChild()
        }
      })
      killer.unref()
      return
    } catch {
      // Fall through to the direct-child best effort when taskkill cannot start.
    }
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
}
