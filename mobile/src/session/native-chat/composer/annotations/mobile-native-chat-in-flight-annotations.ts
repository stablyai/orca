import type { MobileNativeChatDraftAnnotation } from './mobile-native-chat-annotations'
import { releaseSettledAnnotationTombstones } from './mobile-native-chat-annotation-tombstones'
import { saveMobileNativeChatAnnotations } from './mobile-native-chat-annotations-persistence'
import type { MobileNativeChatSavedInFlightAnnotation } from './mobile-native-chat-saved-annotations'

type InFlightAnnotationRecord = {
  readonly scope: string
  readonly composerText: string
  annotations: readonly MobileNativeChatDraftAnnotation[]
  readonly referencedIds: ReadonlySet<string>
}

const MAX_SETTLED_IDS_PER_SCOPE = 256
const recordsBySendId = new Map<string, InFlightAnnotationRecord>()
const settledSendIdsByScope = new Map<string, Set<string>>()

function recordSettledSendId(scope: string, id: string): void {
  let settled = settledSendIdsByScope.get(scope)
  if (!settled) {
    settled = new Set<string>()
    settledSendIdsByScope.set(scope, settled)
  }
  settled.add(id)
  while (settled.size > MAX_SETTLED_IDS_PER_SCOPE) {
    const oldest = settled.values().next().value
    if (oldest === undefined) {
      break
    }
    settled.delete(oldest)
  }
}

export function recordInFlightSendAnnotations(
  scope: string,
  id: string,
  composerText: string,
  items: readonly MobileNativeChatDraftAnnotation[]
): void {
  if (items.length === 0) {
    return
  }
  recordsBySendId.set(id, {
    scope,
    composerText,
    annotations: items,
    referencedIds: new Set(items.map((note) => note.id))
  })
  saveMobileNativeChatAnnotations(scope, 'immediate')
}

export function readInFlightSendAnnotations(
  id: string
): { composerText: string; annotations: readonly MobileNativeChatDraftAnnotation[] } | null {
  const record = recordsBySendId.get(id)
  return record ? { composerText: record.composerText, annotations: record.annotations } : null
}

export function readUnsettledInFlightAnnotationIds(scope: string): ReadonlySet<string> {
  const ids = new Set<string>()
  for (const record of recordsBySendId.values()) {
    if (record.scope !== scope) {
      continue
    }
    for (const id of record.referencedIds) {
      ids.add(id)
    }
  }
  return ids
}

/** Removes deleted/cleared annotation IDs from unsettled in-flight sends and persists immediately. */
export function pruneInFlightSendAnnotations(scope: string, ids?: ReadonlySet<string>): boolean {
  let changed = false
  for (const record of recordsBySendId.values()) {
    if (record.scope !== scope || record.annotations.length === 0) {
      continue
    }
    const next = ids ? record.annotations.filter((note) => !ids.has(note.id)) : []
    if (next.length !== record.annotations.length) {
      record.annotations = next
      changed = true
    }
  }
  if (changed) {
    saveMobileNativeChatAnnotations(scope, 'immediate')
  }
  return changed
}

export function settleInFlightSendAnnotations(
  scope: string,
  id: string
): readonly MobileNativeChatDraftAnnotation[] | undefined {
  recordSettledSendId(scope, id)
  const record = recordsBySendId.get(id)
  if (!record) {
    return undefined
  }
  recordsBySendId.delete(id)
  releaseSettledAnnotationTombstones(
    scope,
    record.referencedIds,
    readUnsettledInFlightAnnotationIds(scope)
  )
  saveMobileNativeChatAnnotations(scope, 'immediate')
  return record.annotations
}

/** Hydrates saved in-flight annotation metadata, skipping any send already settled in this session. */
export function hydrateSavedMobileNativeChatInFlightAnnotations(
  scope: string,
  entries: readonly MobileNativeChatSavedInFlightAnnotation[]
): void {
  const settled = settledSendIdsByScope.get(scope)
  let skippedSettled = false
  for (const entry of entries) {
    if (settled?.has(entry.id)) {
      skippedSettled = true
      continue
    }
    if (!recordsBySendId.has(entry.id)) {
      recordsBySendId.set(entry.id, {
        scope,
        composerText: entry.composerText,
        annotations: entry.annotations,
        referencedIds: new Set(entry.annotations.map((note) => note.id))
      })
    }
  }
  if (skippedSettled) {
    saveMobileNativeChatAnnotations(scope, 'immediate')
  }
}

export function readMobileNativeChatInFlightAnnotationsByScope(): Map<
  string,
  MobileNativeChatSavedInFlightAnnotation[]
> {
  const byScope = new Map<string, MobileNativeChatSavedInFlightAnnotation[]>()
  for (const [id, record] of recordsBySendId) {
    byScope.set(record.scope, [
      ...(byScope.get(record.scope) ?? []),
      { id, composerText: record.composerText, annotations: record.annotations }
    ])
  }
  return byScope
}

export function retireInFlightSendAnnotations(scope: string): void {
  settledSendIdsByScope.delete(scope)
  for (const [id, record] of recordsBySendId) {
    if (record.scope === scope) {
      recordsBySendId.delete(id)
    }
  }
}
