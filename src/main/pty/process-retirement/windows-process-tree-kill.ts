import { execFile } from 'node:child_process'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { admitSelfInitiatedTreeKill } from './own-chromium-tree-kill-guard'

export type WindowsTreeKiller = (rootPid: number, deps?: { site?: string }) => Promise<void>

type TaskkillOptions = { execFileImpl?: typeof execFile; site?: string }
type TaskkillWorker = (pid: number, native: () => Promise<number | null>) => Promise<number | null>
let taskkillWorker: TaskkillWorker | null = null

export function setTaskkillWorker(worker: TaskkillWorker | null): void {
  taskkillWorker = worker
}

/** Bound hung taskkill so killRoot still runs in killWithDescendantSweep. */
export const WINDOWS_PROCESS_TREE_KILL_TIMEOUT_MS = 5_000

/** Best-effort tree kill; resolves true only when taskkill exits successfully. */
export async function terminateWindowsProcessTree(
  rootPid: number,
  deps: TaskkillOptions = {}
): Promise<boolean> {
  return (await windowsTaskkillExitCode(rootPid, deps)) === 0
}

/** Null means there is no confirmed exit code to act on. */
export function windowsTaskkillExitCode(
  rootPid: number,
  deps: TaskkillOptions
): Promise<number | null> {
  if (!Number.isInteger(rootPid) || rootPid <= 0) {
    return Promise.resolve(null)
  }
  const site = deps.site ?? 'windows-process-tree-kill'
  if (!admitSelfInitiatedTreeKill({ pid: rootPid, site, scope: 'win-taskkill-tree' })) {
    return Promise.resolve(null)
  }
  const native = () => runTaskkill(rootPid, deps.execFileImpl ?? execFile)
  return !deps.execFileImpl && taskkillWorker ? taskkillWorker(rootPid, native) : native()
}

function runTaskkill(rootPid: number, run: typeof execFile): Promise<number | null> {
  return new Promise((resolve) => {
    run(
      windowsSystem32Binary('taskkill.exe'),
      ['/pid', String(rootPid), '/T', '/F'],
      {
        timeout: WINDOWS_PROCESS_TREE_KILL_TIMEOUT_MS,
        windowsHide: true
      },
      (error) => {
        resolve(error === null ? 0 : typeof error.code === 'number' ? error.code : null)
      }
    )
  })
}
