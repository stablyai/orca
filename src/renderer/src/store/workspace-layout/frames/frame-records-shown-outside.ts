import { recordLayoutFallback } from '../../../../../shared/workspace-layout/layout-fallback-counters'

/** Ids of records the store shows outside `keys`, computed only when first asked: a tab a build
 *  drops may live on in a workspace another build of the same flush already moved it to. */
export function shownOutside<T extends { id: string }>(
  byWorkspace: Readonly<Record<string, readonly T[]>>,
  keys: readonly string[]
): (id: string) => boolean {
  let ids: Set<string> | null = null
  return (id) => {
    if (!ids) {
      recordLayoutFallback('renderer_frame.shown_outside_full_scan')
      const keySet = new Set(keys)
      ids = new Set(
        Object.entries(byWorkspace).flatMap(([key, records]) =>
          keySet.has(key) ? [] : records.map((record) => record.id)
        )
      )
    }
    return ids.has(id)
  }
}
