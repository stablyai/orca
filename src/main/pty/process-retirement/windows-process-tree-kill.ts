import { execFile } from 'node:child_process'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import {
  canSpawnOnWorkerThread,
  spawnProcessOnWorkerThread
} from '../../worker-thread-child-process/worker-thread-child-process'
import { admitSelfInitiatedTreeKill } from './own-chromium-tree-kill-guard'

export type WindowsTreeKiller = (rootPid: number, deps?: { site?: string }) => Promise<void>

/** Bound hung taskkill so killRoot still runs in killWithDescendantSweep. */
export const WINDOWS_PROCESS_TREE_KILL_TIMEOUT_MS = 5_000

function runTaskkillViaExecFile(
  run: typeof execFile,
  taskkill: string,
  args: string[]
): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      run(
        taskkill,
        args,
        {
          timeout: WINDOWS_PROCESS_TREE_KILL_TIMEOUT_MS,
          windowsHide: true
        },
        (error) => {
          resolve(error === null)
        }
      )
    } catch {
      resolve(false)
    }
  })
}

/** Best-effort tree kill; resolves true only when taskkill exits successfully. */
export function terminateWindowsProcessTree(
  rootPid: number,
  deps: { execFileImpl?: typeof execFile; site?: string } = {}
): Promise<boolean> {
  if (!Number.isInteger(rootPid) || rootPid <= 0) {
    return Promise.resolve(false)
  }
  const site = deps.site ?? 'windows-process-tree-kill'
  if (!admitSelfInitiatedTreeKill({ pid: rootPid, site, scope: 'win-taskkill-tree' })) {
    return Promise.resolve(false)
  }
  const taskkill = windowsSystem32Binary('taskkill.exe')
  const args = ['/pid', String(rootPid), '/T', '/F']
  if (!deps.execFileImpl && canSpawnOnWorkerThread()) {
    // Process creation blocks its thread on Windows; run taskkill off the main thread (#49060).
    return new Promise((resolve) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      let killer: ReturnType<typeof spawnProcessOnWorkerThread> | null = null
      const finish = (ok: boolean): void => {
        if (settled) {
          return
        }
        settled = true
        if (timer !== undefined) {
          clearTimeout(timer)
          timer = undefined
        }
        killer?.removeAllListeners()
        resolve(ok)
      }
      const fallbackToExecFile = (): void => {
        if (settled) {
          return
        }
        settled = true
        if (timer !== undefined) {
          clearTimeout(timer)
          timer = undefined
        }
        killer?.removeAllListeners()
        void runTaskkillViaExecFile(execFile, taskkill, args).then(resolve, () => resolve(false))
      }
      try {
        killer = spawnProcessOnWorkerThread({ program: taskkill, args })
        killer.stdin.end()
        killer.discardOutput()
      } catch {
        fallbackToExecFile()
        return
      }
      timer = setTimeout(() => {
        killer?.cancelPendingSpawn()
        killer?.kill()
        finish(false)
      }, WINDOWS_PROCESS_TREE_KILL_TIMEOUT_MS)
      timer.unref?.()
      killer.once('error', () => {
        if (!killer?.pid) {
          fallbackToExecFile()
          return
        }
        finish(false)
      })
      killer.once('close', (code) => finish(code === 0))
    })
  }
  return runTaskkillViaExecFile(deps.execFileImpl ?? execFile, taskkill, args)
}
