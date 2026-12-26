// Record each store only after durable rewrite so crashes retry the unfinished stores.
import type { WslMoveCutover } from '../../../../shared/wsl-move/wsl-move-cutover'
import { WSL_MOVE_RENDERER_REWRITE_STORE_IDS } from '../../../../shared/wsl-move/wsl-move-renderer-rewrite-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { OrcadMigrationPathRewriter } from '../../migrating-orcad-catalog/path-rewrite/orcad-migration-path-rewrite'

export type WslMoveDesktopRewriteContext = {
  cutover: Readonly<WslMoveCutover>
  rewritePath: OrcadMigrationPathRewriter
  destinationHostId: `runtime:${string}`
  /** `cutover.seededHostWorkspaceIds` holds what earlier runs handed over. */
  recordSeededHostWorkspaceIds: (workspaceIds: readonly string[]) => void
}

export const WSL_MOVE_HOST_SESSION_SEED_STORE_ID = 'host-session-seed'

export type WslMoveMainRewriteStore = {
  id: string
  side: 'main'
  /** Resolve durably before the journal records this store. */
  flush: () => Promise<void> | void
} & (
  | {
      windowState?: undefined
      /** Must be idempotent: crashes before the ledger write rerun this step. */
      run: (context: WslMoveDesktopRewriteContext) => Promise<void> | void
    }
  | {
      /** Rewrites state open windows also save, so they lock and save into this session before it runs. */
      windowState: () => Pick<WorkspaceSessionState, 'openFilesByWorktree'>
      /** Synchronous, so no window can open on part of a late rewrite. */
      run: (context: WslMoveDesktopRewriteContext) => void
    }
)

export type WslMoveWindowStateStore = Extract<
  WslMoveMainRewriteStore,
  { windowState: () => unknown }
>

export type WslMoveRendererRewriteStore = {
  id: string
  side: 'renderer'
}

export type WslMoveDesktopRewriteStore = WslMoveMainRewriteStore | WslMoveRendererRewriteStore

// Match the journal schema so every registered store fits its ledger.
const STORE_ID_PATTERN = /^[A-Za-z0-9:._-]{1,128}$/
const MAX_STORES = 256

const stores: WslMoveDesktopRewriteStore[] = []
/** By move: seeds in the profile that no flush has put on disk yet. A restart drops both. */
export const wslMoveUnflushedSeeds = new Map<string, readonly string[]>()
let registryComplete = false

// A failed lazy startup must leave the journal pending and the same store IDs free for retry.
export function initializeWslMoveDesktopRewriteStores(register: () => void): void {
  const start = stores.length
  try {
    register()
    registryComplete = true
  } catch (error) {
    stores.length = start
    throw error
  }
}

export function isWslMoveDesktopRewriteRegistryComplete(): boolean {
  return registryComplete
}

export function setWslMoveDesktopRewriteRegistryCompleteForTests(complete: boolean): boolean {
  const previous = registryComplete
  registryComplete = complete
  return previous
}

/** Main stores run in registration order; renderer acknowledgements can arrive independently. */
export function registerWslMoveDesktopRewriteStore(store: WslMoveDesktopRewriteStore): void {
  if (!STORE_ID_PATTERN.test(store.id)) {
    throw new Error('wsl_move_rewrite_store_id_invalid')
  }
  if (stores.some((entry) => entry.id === store.id)) {
    throw new Error('wsl_move_rewrite_store_duplicate')
  }
  if (stores.length >= MAX_STORES) {
    throw new Error('wsl_move_rewrite_store_limit')
  }
  stores.push(store)
}

/** The renderer's localStorage stores; the renderer rewrites and records each. */
export function registerWslMoveRendererRewriteStores(): void {
  for (const id of WSL_MOVE_RENDERER_REWRITE_STORE_IDS) {
    registerWslMoveDesktopRewriteStore({ id, side: 'renderer' })
  }
}

export function listWslMoveDesktopRewriteStores(): readonly WslMoveDesktopRewriteStore[] {
  return stores
}

export function pendingWslMoveDesktopRewriteStores(
  ledger: readonly string[]
): WslMoveDesktopRewriteStore[] {
  const recorded = new Set(ledger)
  return stores.filter((entry) => !recorded.has(entry.id))
}

export function resetWslMoveDesktopRewriteStoresForTests(): void {
  stores.length = 0
  wslMoveUnflushedSeeds.clear()
  registryComplete = false
}
