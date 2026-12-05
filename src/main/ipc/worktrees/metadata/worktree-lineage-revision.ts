import { randomUUID } from 'node:crypto'
import { WORKSPACE_LINEAGE_DOMAINS } from '../../../persistence/profile-save-domains'
import type { Store } from '../../../persistence/loading-store/store'

type LineageWriteSource = Partial<Pick<Store, 'onStateWritten'>>

const WORKSPACE_LINEAGE_DOMAIN_SET: ReadonlySet<string> = new Set(WORKSPACE_LINEAGE_DOMAINS)
const lineageRevisionsByStore = new WeakMap<LineageWriteSource, { epoch: string; seq: number }>()

/** Changes on every saved write that can touch lineage; null when the store can't report its writes. */
export function worktreeLineageRevision(store: LineageWriteSource): string | null {
  if (typeof store.onStateWritten !== 'function') {
    return null
  }
  let state = lineageRevisionsByStore.get(store)
  if (!state) {
    state = { epoch: randomUUID(), seq: 1 }
    const tracked = state
    store.onStateWritten((domains) => {
      if (
        domains === undefined ||
        domains.some((domain) => WORKSPACE_LINEAGE_DOMAIN_SET.has(domain))
      ) {
        tracked.seq += 1
      }
    })
    lineageRevisionsByStore.set(store, state)
  }
  return `${state.epoch}:${state.seq}`
}
