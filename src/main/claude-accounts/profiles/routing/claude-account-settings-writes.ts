import { isAbsolute, join, relative, sep } from 'node:path'
import { PrioritySemaphore } from '../../../../shared/concurrency/priority-semaphore'

const writers = new PrioritySemaphore(1)

/**
 * Orca's writers of account folders' settings.json take turns: theme sync on main and the
 * settings worker each read, merge and save the whole file, so overlapping runs would drop each
 * other's keys. Both start from main, and the single-instance lock keeps any other Orca out of
 * this data folder, so an in-process queue covers every Orca writer.
 */
export async function serializeClaudeAccountSettingsWrites<T>(
  write: () => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  const release = await writers.acquire(0, signal)
  try {
    signal?.throwIfAborted()
    return await write()
  } finally {
    release()
  }
}

export function claudeAccountSettingsWriterWaiting(): boolean {
  return writers.pendingCount > 0
}

/** True for `<dataRoot>/claude-profiles/<id>/home`, an account folder Orca manages. */
export function isClaudeProfileHome(dataRoot: string, dir: string): boolean {
  const path = relative(join(dataRoot, 'claude-profiles'), dir)
  const parts = path.split(sep)
  return (
    !isAbsolute(path) &&
    parts.length === 2 &&
    parts[1] === 'home' &&
    parts[0] !== '' &&
    parts[0] !== '..'
  )
}

/**
 * Resolves true once Orca's writer turn is held, held until `until` settles. Resolves false, and
 * stops waiting for the turn, when `until` settles first: a setup worker that has exited.
 */
async function holdClaudeAccountSettingsWrites(
  until: Promise<unknown>,
  signal: AbortSignal
): Promise<boolean> {
  const finished = new AbortController()
  const end = (): void => finished.abort()
  const settled = until.then(end, end)
  const release = await writers
    .acquire(0, AbortSignal.any([signal, finished.signal]))
    .catch(() => null)
  if (!release) {
    return false
  }
  if (signal.aborted || finished.signal.aborted) {
    release()
    return false
  }
  void settled.then(release)
  return true
}

/** Queued setup writers can withdraw individually on worker exit or as a group on removal. */
export class ClaudeProfileSetupTurns {
  private readonly pending = new Map<string, Set<AbortController>>()

  async hold(accountId: string, finished: Promise<void>): Promise<boolean> {
    const turn = new AbortController()
    const turns = this.pending.get(accountId) ?? new Set<AbortController>()
    this.pending.set(accountId, turns)
    turns.add(turn)
    try {
      return await holdClaudeAccountSettingsWrites(finished, turn.signal)
    } finally {
      turns.delete(turn)
      if (turns.size === 0 && this.pending.get(accountId) === turns) {
        this.pending.delete(accountId)
      }
    }
  }

  withdraw(accountId: string): void {
    for (const turn of this.pending.get(accountId) ?? []) {
      turn.abort()
    }
    this.pending.delete(accountId)
  }

  dispose(): void {
    for (const accountId of this.pending.keys()) {
      this.withdraw(accountId)
    }
  }
}
