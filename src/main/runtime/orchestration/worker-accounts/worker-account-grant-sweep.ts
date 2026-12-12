import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import type { OrchestrationDb } from '../db/orchestration-db'
import { checkGrantDirectory } from './worker-account-grant-directory'
import { grantsPeersDir, peerGrantsDir, removeStoredGrant } from './worker-account-grant-store'
import { WORKER_SETTLED_STATES } from '../terminal-authority/release/worker-terminal-ownership'

// A start puts its grant first; one this old with no Dispatch never started.
const UNCLAIMED_GRACE_MS = 15 * 60_000

type GrantUse = { state: string; release_state: string | null }

/** The Dispatches this coordinator started on the grant (as its account or a review grant), with
 *  their state and terminal release. */
function grantUses(db: OrchestrationDb, peer: string, grantId: string): GrantUse[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT names exactly these two columns.
  return db.db
    .prepare(
      `SELECT w.state, r.release_state FROM worker_dispatches w
       JOIN dispatch_contexts d ON d.id = w.dispatch_id
       JOIN peer_runs p ON p.run_id = d.run_id
       LEFT JOIN worker_terminal_resources r ON r.owner_dispatch_id = w.dispatch_id
       WHERE p.peer_fingerprint = ? AND json_valid(w.start_options)
         AND (json_extract(w.start_options, '$.account.grantId') = ?
           OR EXISTS (SELECT 1 FROM json_each(w.start_options, '$.review.grants') g
                      WHERE json_extract(g.value, '$.grantId') = ?))`
    )
    .all(peer, grantId, grantId) as GrantUse[]
}

/** Settled, with its terminal released or never made: that Dispatch can no longer resume. */
function isDone(use: GrantUse): boolean {
  return (
    WORKER_SETTLED_STATES.some((state) => state === use.state) &&
    (use.release_state === null || use.release_state === 'released')
  )
}

/** Every Dispatch on the grant is done, or none claimed it in time. False when the file is gone. */
async function isSpent(
  db: OrchestrationDb,
  file: string,
  peer: string,
  grantId: string,
  now: number
): Promise<boolean> {
  const uses = grantUses(db, peer, grantId)
  if (uses.length > 0) {
    return uses.every(isDone)
  }
  const stats = await lstat(file).catch(() => null)
  return stats?.isFile() === true && now - stats.mtimeMs >= UNCLAIMED_GRACE_MS
}

/**
 * Deletes the logins of workers that can no longer resume: every Dispatch started on the grant has
 * released its terminal, or none ever started. A long-lived token must not outlive its work on disk.
 */
export async function sweepWorkerAccountGrants(
  db: OrchestrationDb,
  userDataPath: string = getAppEnvironment().getPath('userData'),
  now: number = Date.now()
): Promise<string[]> {
  let peers: string[]
  try {
    const dir = grantsPeersDir(userDataPath)
    await checkGrantDirectory(userDataPath, dir)
    peers = await readdir(dir)
  } catch {
    return []
  }
  const removed: string[] = []
  for (const peerDir of peers) {
    let peer: string
    let dir: string
    try {
      peer = decodeURIComponent(peerDir)
      if (encodeURIComponent(peer) !== peerDir) {
        continue
      }
      dir = peerGrantsDir(userDataPath, peer)
      await checkGrantDirectory(userDataPath, dir)
    } catch {
      continue
    }
    const names = await readdir(dir).catch((): string[] => [])
    for (const name of names.filter((entry) => /^[a-z0-9-]{8,64}\.json$/.test(entry))) {
      const grantId = name.slice(0, -'.json'.length)
      if (
        (await isSpent(db, join(dir, name), peer, grantId, now)) &&
        (await removeStoredGrant(userDataPath, peer, grantId))
      ) {
        removed.push(grantId)
      }
    }
  }
  return removed
}
