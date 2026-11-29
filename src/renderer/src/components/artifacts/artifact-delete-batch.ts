import type { ArtifactListItem } from '../../../../shared/artifacts/artifacts'

export type ArtifactDeleteOutcome = 'deleted' | 'stale' | 'failed'

export type ArtifactDeleteBatchOutcome = {
  deletedCount: number
  /** The row that failed and how many after it were never tried; they stay listed for a retry. */
  failed: { item: ArtifactListItem; untried: number } | null
}

/** The one running delete operation's token. A ref, not render state: two invocations from one render
 * both read the same state, so only a synchronous reservation keeps the second from sending again. */
export type ArtifactDeleteLock = { current: symbol | null }

/** A fresh token when no delete is running, else null: one delete operation at a time. */
export function reserveArtifactDelete(lock: ArtifactDeleteLock): symbol | null {
  if (lock.current !== null) {
    return null
  }
  const token = Symbol('artifact-delete')
  lock.current = token
  return token
}

/** Runs `run` under `token` and then releases the lock only if it still holds this token, so a late
 * finish never frees another operation's reservation. Module-level: React Compiler cannot lower
 * try/finally inside the hook. */
export async function runReservedArtifactDelete<T>(
  lock: ArtifactDeleteLock,
  token: symbol,
  run: () => Promise<T>,
  release: () => void
): Promise<T> {
  try {
    return await run()
  } finally {
    if (lock.current === token) {
      lock.current = null
    }
    release()
  }
}

export function uniqueArtifactsBySlug(items: readonly ArtifactListItem[]): ArtifactListItem[] {
  const seen = new Set<string>()
  return items.filter(
    ({ artifact }) => !seen.has(artifact.slug) && Boolean(seen.add(artifact.slug))
  )
}

/** "Don't ask again" was given for one artifact at a time, so it never waives a bulk confirm. */
export function artifactDeleteNeedsConfirm(itemCount: number, skipSingleConfirm: boolean): boolean {
  return itemCount > 1 || !skipSingleConfirm
}

/** Deletes one row at a time; the first failure stops the rest, and a switched account stops quietly. */
export async function deleteArtifactBatch(
  items: readonly ArtifactListItem[],
  {
    deleteOne,
    isCurrent,
    onSettled
  }: {
    deleteOne: (slug: string) => Promise<ArtifactDeleteOutcome>
    isCurrent: () => boolean
    onSettled: (slug: string, outcome: ArtifactDeleteOutcome) => void
  }
): Promise<ArtifactDeleteBatchOutcome> {
  let deletedCount = 0
  for (const [index, item] of items.entries()) {
    if (!isCurrent()) {
      break
    }
    const slug = item.artifact.slug
    const outcome = await deleteOne(slug)
    if (outcome === 'deleted') {
      deletedCount += 1
    }
    onSettled(slug, outcome)
    if (outcome === 'failed') {
      return { deletedCount, failed: { item, untried: items.length - index - 1 } }
    }
  }
  return { deletedCount, failed: null }
}
