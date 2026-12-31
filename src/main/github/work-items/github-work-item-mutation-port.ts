import type { GitHubWorkItemMutation } from '../../ipc/source-control/github-work-item-mutation-events'

type GitHubWorkItemMutationBroadcaster = (
  payload: GitHubWorkItemMutation,
  senderId?: number
) => void

const headless: GitHubWorkItemMutationBroadcaster = () => {}

let current: GitHubWorkItemMutationBroadcaster = headless

export function setGitHubWorkItemMutationPort(
  broadcaster: GitHubWorkItemMutationBroadcaster | null
): void {
  current = broadcaster ?? headless
}

export function broadcastGitHubWorkItemMutation(
  payload: GitHubWorkItemMutation,
  senderId?: number
): void {
  current(payload, senderId)
}

const CLIENT_WRITE_WINDOW_MS = 5_000
/** Items announced within the window; true when another write came since. */
const recentClientWrites = new Map<string, boolean>()

function announceAndOpenWindow(key: string, payload: GitHubWorkItemMutation): void {
  recentClientWrites.set(key, false)
  current(payload)
  setTimeout(() => {
    if (recentClientWrites.get(key)) {
      announceAndOpenWindow(key, payload)
    } else {
      recentClientWrites.delete(key)
    }
  }, CLIENT_WRITE_WINDOW_MS).unref()
}

/** Tells this host's windows of a phone's or paired client's write. Each telling costs a GitHub read, so a burst on one item is told at once and then every few seconds. */
export function announceClientGitHubWrite(
  repo: { id: string; path: string },
  type: GitHubWorkItemMutation['type'],
  number: number,
  result: boolean | { ok: boolean }
): void {
  const ok = typeof result === 'boolean' ? result : result.ok
  if (!ok || current === headless) {
    return
  }
  const key = JSON.stringify([repo.id, type, number])
  if (recentClientWrites.has(key)) {
    recentClientWrites.set(key, true)
    return
  }
  announceAndOpenWindow(key, { repoPath: repo.path, repoId: repo.id, type, number })
}
