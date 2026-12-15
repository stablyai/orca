import {
  nativeChatComposerDraftStorage,
  parseStoredNativeChatComposerDraft,
  type NativeChatComposerDraftImage,
  type NativeChatComposerDraftOwner
} from './native-chat-composer-draft-storage'
import type { DraftRecord } from './native-chat-composer-draft-memory'

export type DraftImageCheck = {
  image: NativeChatComposerDraftImage
  /** The object itself is the current attempt token. */
  attempt?: { authority: string }
}
export const restoredImageChecks = new Map<string, readonly DraftImageCheck[]>()
export const NO_IMAGE_CHECKS: readonly DraftImageCheck[] = []

export function restoredImageKey(image: NativeChatComposerDraftImage): string {
  return JSON.stringify([image.id, image.path, image.connectionId])
}

/** Ordinary edits prune work; restore boundaries register only newly introduced tuples. */
export function reconcileRestoredImageChecks(
  scopeKey: string,
  images: readonly NativeChatComposerDraftImage[],
  previous: readonly NativeChatComposerDraftImage[] = images
): void {
  const current = restoredImageChecks.get(scopeKey) ?? NO_IMAGE_CHECKS
  const held = new Set(
    images
      .filter((image) => image.path && image.unavailableName === undefined)
      .map(restoredImageKey)
  )
  const before = new Set(previous.map(restoredImageKey))
  const next = current.filter((entry) => held.has(restoredImageKey(entry.image)))
  for (const image of images) {
    if (held.has(restoredImageKey(image)) && !before.has(restoredImageKey(image))) {
      next.push({ image })
    }
  }
  if (next.length !== current.length || next.some((entry, index) => entry !== current[index])) {
    if (next.length) {
      restoredImageChecks.set(scopeKey, next)
    } else {
      restoredImageChecks.delete(scopeKey)
    }
  }
}

export function isNativeChatEditDraft(scopeKey: string): boolean {
  return scopeKey.startsWith('queued-edit:')
}

/** Setup survives view close; only queued edits require an open editor lease. */
export function isNativeChatSetupDraft(scopeKey: string): boolean {
  return scopeKey.startsWith('agent-setup:')
}

export function isNativeChatMemoryOnlyDraft(scopeKey: string): boolean {
  return isNativeChatEditDraft(scopeKey) || isNativeChatSetupDraft(scopeKey)
}

export const MAX_RESIDENT_DRAFT_RECORDS = 100
// Clean persisted drafts evicted from memory stay indexed by owner so workspace cleanup deletes them and subscribe rehydrates them on demand.
export const evictedPersistedScopes = new Map<string, NativeChatComposerDraftOwner | undefined>()
const pendingEvictedRehydrations = new Set<string>()

export function trimIdlePersistedDraftRecords(args: {
  protectedScope: string
  records: Map<string, DraftRecord>
  gaveUp: boolean
  canEvict: (scopeKey: string) => boolean
  onEvict: (scopeKey: string, draft: DraftRecord) => void
}): void {
  if (args.records.size <= MAX_RESIDENT_DRAFT_RECORDS || args.gaveUp) {
    return
  }
  const evictable: [string, DraftRecord][] = []
  for (const [scopeKey, draft] of args.records) {
    if (scopeKey !== args.protectedScope && args.canEvict(scopeKey)) {
      evictable.push([scopeKey, draft])
    }
  }
  if (evictable.length === 0) {
    return
  }
  evictable.sort(([, a], [, b]) => a.savedAt - b.savedAt)
  let excess = args.records.size - MAX_RESIDENT_DRAFT_RECORDS
  for (const [scopeKey, draft] of evictable) {
    if (excess <= 0) {
      break
    }
    args.onEvict(scopeKey, draft)
    evictedPersistedScopes.set(scopeKey, draft.owner)
    excess -= 1
  }
}

export function rehydrateEvictedNativeChatDraft(args: {
  scopeKey: string
  hasRecord: () => boolean
  hasLocalChange: () => boolean
  install: (draft: DraftRecord) => void
  notify: () => void
}): void {
  const { scopeKey } = args
  if (
    !evictedPersistedScopes.has(scopeKey) ||
    args.hasRecord() ||
    args.hasLocalChange() ||
    pendingEvictedRehydrations.has(scopeKey)
  ) {
    return
  }
  pendingEvictedRehydrations.add(scopeKey)
  void nativeChatComposerDraftStorage()
    .read(scopeKey)
    .then((stored) => {
      if (!evictedPersistedScopes.has(scopeKey) || args.hasRecord() || args.hasLocalChange()) {
        return
      }
      const parsed = parseStoredNativeChatComposerDraft(stored)
      if (!parsed) {
        evictedPersistedScopes.delete(scopeKey)
        return
      }
      args.install(parsed)
      args.notify()
    })
    .catch(() => {})
    .finally(() => {
      pendingEvictedRehydrations.delete(scopeKey)
    })
}
