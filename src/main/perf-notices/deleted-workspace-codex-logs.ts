import { stat } from 'node:fs/promises'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { listCodexRolloutsOfDeletedWorkspaces } from '../workspaces/cleanup/chat-history/deleted-workspace-chat-history'

// Why: the listing stats every transcript in scope, so one reading serves a day of notice checks.
const READ_INTERVAL_MS = 24 * 60 * 60_000
const READ_DEADLINE_MS = 2 * 60_000

let cached: { readAt: number; read: Promise<number> } | null = null

/** One stat per rollout, one at a time: sizes only, never contents. */
async function measure(store: RuntimeStore): Promise<number> {
  let bytes = 0
  for (const path of await listCodexRolloutsOfDeletedWorkspaces(store)) {
    bytes += await stat(path).then(
      (stats) => stats.size,
      () => 0
    )
  }
  return bytes
}

/** Bytes of Codex chat logs the "Delete chat history with the workspace" sweep would consider;
 *  0 when unknown. Concurrent callers share one reading, and a hung one answers 0 at its deadline. */
export function readDeletedWorkspaceCodexLogBytes(store: RuntimeStore): Promise<number> {
  const now = Date.now()
  if (!cached || now - cached.readAt >= READ_INTERVAL_MS) {
    cached = { readAt: now, read: measure(store).catch(() => 0) }
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<number>((resolve) => {
    timer = setTimeout(() => resolve(0), READ_DEADLINE_MS)
  })
  return Promise.race([cached.read, deadline]).finally(() => clearTimeout(timer))
}
