// Orca Cloud's warm-up and failed-import handling for upstream's lazy RPC method groups (orcad post-ready work).
import type { LazyRpcMethodGroup } from '../lazy-rpc-method-group'
import { mapDispatcherError } from '../responses/dispatcher-error-response'

/** Imports every lazy group's handler modules now, so the first call does not wait on them.
 *  Registration still happens on that call. Never rejects; a failed import retries on first use. */
export async function preloadLazyRpcMethodGroups(
  groups: readonly LazyRpcMethodGroup[]
): Promise<void> {
  await Promise.all(
    groups.map((group) =>
      group.load().then(
        () => undefined,
        (error: unknown) => {
          const reason = error instanceof Error ? error.message : String(error)
          console.warn(`[runtime] RPC methods failed to load: ${reason}`)
        }
      )
    )
  )
}

/** A failed group import answers this call with an error; the next call retries the import. */
export function rejectOnGroupLoadFailure(
  request: Parameters<typeof mapDispatcherError>[0],
  meta: Parameters<typeof mapDispatcherError>[1]
): (error: unknown) => { rejected: ReturnType<typeof mapDispatcherError> } {
  return (error) => ({ rejected: mapDispatcherError(request, meta, error) })
}
