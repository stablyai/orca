import { sha256 } from '#shared/hashing/sha256'
import { bytesToHex } from '#shared/hashing/orca-hook-content-hash'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { SavedThread, SidebarThread } from '../thread-record'
import type { ActivityThreadSnapshot } from '../../../activity/threads/activity-thread-projection'

// Worktree ids contain absolute paths. Match their digests against the current catalog on load.
const prefix = 'web-snooze:'
function workspaceDigest(workspace: string): string {
  return prefix + bytesToHex(sha256(new TextEncoder().encode(workspace)))
}

export function webSnoozeKey(key: string): string {
  const [host, workspace, ...session] = JSON.parse(key)
  return JSON.stringify([host, workspaceDigest(workspace), ...session])
}

export function webSnoozeRecord(row: SavedThread): SavedThread {
  return {
    ...row,
    key: webSnoozeKey(row.key),
    workspace: workspaceDigest(row.workspace),
    title: row.agent,
    untitled: true,
    cwd: undefined,
    pendingClose: undefined
  }
}

export function resolveWebSnoozes(
  rows: Map<string, SavedThread>,
  active: readonly SidebarThread[],
  worktrees: ActivityThreadSnapshot['storeData']['worktreesByRepo'],
  detected: ActivityThreadSnapshot['storeData']['detectedWorktreesByRepo'],
  folders: ActivityThreadSnapshot['storeData']['folderWorkspaces']
): Map<string, SavedThread> {
  let known: Map<string, string> | undefined
  let result = rows
  for (const row of rows.values()) {
    if (!row.workspace.startsWith(prefix)) {
      continue
    }
    if (!known) {
      const ids = new Set(active.map((thread) => thread.worktree.id))
      for (const group of [worktrees, detected]) {
        for (const items of Object.values(group ?? {})) {
          for (const item of items ?? []) {
            ids.add(item.id)
          }
        }
      }
      for (const folder of folders ?? []) {
        ids.add(folderWorkspaceKey(folder.id))
      }
      known = new Map([...ids].map((id) => [workspaceDigest(id), id]))
    }
    const workspace = known.get(row.workspace)
    if (!workspace) {
      continue
    }
    const key = row.key.replace(JSON.stringify(row.workspace), () => JSON.stringify(workspace))
    if (result === rows) {
      result = new Map(rows)
    }
    result.delete(row.key)
    if (!result.has(key)) {
      result.set(key, { ...row, key, workspace })
    }
  }
  return result
}
