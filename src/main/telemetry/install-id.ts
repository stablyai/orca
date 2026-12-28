import type { Store } from '../persistence/loading-store/store'

// Generate anonymous install identity once during migration; every launch reuses the persisted value.

// Read only: missing migrated identity signals startup ordering, and silent regeneration would conceal it.
export function readInstallId(store: Store): string | undefined {
  return store.getSettings().telemetry?.installId
}
