import { inFlightKey, type SendIdentity } from '../delivery/mobile-native-chat-send-key'
import {
  composeAnnotatedMessageText,
  type MobileNativeChatDraftAnnotation
} from './mobile-native-chat-annotations'
import { releaseSettledAnnotationTombstones } from './mobile-native-chat-annotation-tombstones'
import { saveMobileNativeChatAnnotations } from './mobile-native-chat-annotations-persistence'
import type { MobileNativeChatSavedInFlightAnnotation } from './mobile-native-chat-saved-annotations'

type InFlightAnnotationRecord = SendIdentity & {
  readonly scope: string
  readonly composerText: string
  annotations: readonly MobileNativeChatDraftAnnotation[]
  readonly referencedIds: ReadonlySet<string>
}

const MAX_SETTLED_IDS_PER_SCOPE = 256
const records = new Map<string, InFlightAnnotationRecord>()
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
  identity: SendIdentity,
  composerText: string,
  items: readonly MobileNativeChatDraftAnnotation[]
): void {
  if (items.length === 0) {
    return
  }
  records.set(inFlightKey(scope, identity), {
    ...identity,
    scope,
    composerText,
    annotations: items,
    referencedIds: new Set(items.map((note) => note.id))
  })
  saveMobileNativeChatAnnotations(scope, 'immediate')
}

function matchingKey(scope: string, send: SendIdentity & { text: string }): string {
  const key = inFlightKey(scope, send)
  if (records.has(key)) {
    return key
  }
  // Older rows lack session identity. Only bind one if the complete payload matches.
  const legacyKey = inFlightKey(scope, { id: send.id })
  const legacy = records.get(legacyKey)
  return legacy &&
    composeAnnotatedMessageText(legacy.composerText, legacy.annotations) === send.text
    ? legacyKey
    : key
}

export function readInFlightSendAnnotations(scope: string, send: SendIdentity & { text: string }) {
  const record = records.get(matchingKey(scope, send))
  return record ? { composerText: record.composerText, annotations: record.annotations } : null
}

export function readUnsettledInFlightAnnotationIds(scope: string): ReadonlySet<string> {
  const ids = new Set<string>()
  for (const record of records.values()) {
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
  for (const record of records.values()) {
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
  send: SendIdentity & { text: string }
): readonly MobileNativeChatDraftAnnotation[] | undefined {
  const id = matchingKey(scope, send)
  recordSettledSendId(scope, id)
  const record = records.get(id)
  if (!record) {
    return undefined
  }
  records.delete(id)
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
    const key = inFlightKey(scope, entry)
    if (settled?.has(key)) {
      skippedSettled = true
      continue
    }
    if (!records.has(key)) {
      records.set(key, {
        ...entry,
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
  for (const record of records.values()) {
    byScope.set(record.scope, [
      ...(byScope.get(record.scope) ?? []),
      {
        id: record.id,
        kind: record.kind,
        sessionId: record.sessionId,
        composerText: record.composerText,
        annotations: record.annotations
      }
    ])
  }
  return byScope
}

export function retireInFlightSendAnnotations(scope: string): void {
  settledSendIdsByScope.delete(scope)
  for (const [id, record] of records) {
    if (record.scope === scope) {
      records.delete(id)
    }
  }
}
