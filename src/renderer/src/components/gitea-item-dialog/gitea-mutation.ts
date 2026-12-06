import { toast } from 'sonner'

type MutationResult = { ok: true } | { ok: false; error: string }

/** Runs a Gitea write and its follow-up reads; toasts any failure and never throws. */
export async function runGiteaMutation(
  run: () => Promise<MutationResult>,
  fallbackError: string
): Promise<boolean> {
  try {
    const result = await run()
    if (!result.ok) {
      toast.error(result.error)
    }
    return result.ok
  } catch (error) {
    toast.error(error instanceof Error ? error.message : fallbackError)
    return false
  }
}

/** Re-reads after an accepted write; a failed read is reported without undoing that write. */
export function refreshAfterGiteaWrite<T>(
  read: () => Promise<T>,
  apply: (value: T) => void,
  refreshFailedMessage: string
): void {
  void read().then(apply, () => toast.error(refreshFailedMessage))
}

/** Read order on one list: `started` numbers reads, `applied` is the newest read that has landed. */
export type ReadOrder = { started: number; applied: number }

export function createReadOrder(): ReadOrder {
  return { started: 0, applied: 0 }
}

/**
 * Wraps a setter so an older read never replaces a list a newer read has already applied. A newer
 * read that fails therefore leaves the last applied list in place instead of hiding it.
 */
export function newestReadOnly<T>(
  order: { current: ReadOrder },
  apply: (value: T) => void
): (value: T) => void {
  order.current.started += 1
  const readId = order.current.started
  return (value) => {
    if (readId > order.current.applied) {
      order.current.applied = readId
      apply(value)
    }
  }
}
