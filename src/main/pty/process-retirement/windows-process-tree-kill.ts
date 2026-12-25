import { execFile } from 'node:child_process'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { endWindowsProcessTree } from '../../windows/windows-process-tree-end'
import { admitSelfInitiatedTreeKill } from './own-chromium-tree-kill-guard'

export type WindowsTreeKiller = (rootPid: number, deps?: { site?: string }) => Promise<void>

/** Bound hung taskkill so killRoot still runs in killWithDescendantSweep. */
export const WINDOWS_PROCESS_TREE_KILL_TIMEOUT_MS = 5_000

/** Best-effort tree kill; resolves true only when the whole tree was ended. `timeoutMs` bounds the taskkill fallback. */
export async function terminateWindowsProcessTree(
  rootPid: number,
  {
    site = 'windows-process-tree-kill',
    timeoutMs = WINDOWS_PROCESS_TREE_KILL_TIMEOUT_MS
  }: { site?: string; timeoutMs?: number } = {}
): Promise<boolean> {
  if (!Number.isInteger(rootPid) || rootPid <= 0) {
    return false
  }
  if (!admitSelfInitiatedTreeKill({ pid: rootPid, site, scope: 'win-taskkill-tree' })) {
    return false
  }
  return (await endWindowsProcessTree(rootPid)) ?? taskkill(rootPid, timeoutMs)
}

function taskkill(rootPid: number, timeout: number): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      execFile(
        windowsSystem32Binary('taskkill.exe'),
        ['/pid', String(rootPid), '/T', '/F'],
        { timeout, windowsHide: true },
        (error) => resolve(error === null)
      )
    } catch {
      // Callers still have to end the root through its handle.
      resolve(false)
    }
  })
}
