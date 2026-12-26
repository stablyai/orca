import { draftTextHash } from '../../../../drafts/durable-draft-rows'
import {
  inFlightKey,
  sendIdentity,
  type SendIdentity
} from '../delivery/mobile-native-chat-send-key'
import {
  composeAnnotatedMessageText,
  type MobileNativeChatDraftAnnotation
} from './mobile-native-chat-annotations'
import {
  readDeletedAnnotationIds,
  releaseSettledAnnotationTombstones
} from './mobile-native-chat-annotation-tombstones'
import { saveMobileNativeChatAnnotations } from './mobile-native-chat-annotations-persistence'
import type { MobileNativeChatSavedInFlightAnnotation } from './mobile-native-chat-saved-annotations'

type InFlightAnnotationRecord = SendIdentity & {
  readonly scope: string
  readonly composerText: string
  legacyPayloadHash?: string
  annotations: readonly MobileNativeChatDraftAnnotation[]
  readonly referencedIds: ReadonlySet<string>
}

const MAX_SETTLED_IDS_PER_SCOPE = 256
const records = new Map<string, InFlightAnnotationRecord>()
const settledSendIdsByScope = new Map<string, Map<string, string>>()

function originalHash(entry: MobileNativeChatSavedInFlightAnnotation): string {
  return (
    entry.legacyPayloadHash ??
    draftTextHash(composeAnnotatedMessageText(entry.composerText, entry.annotations))
  )
}

function legacyIdentity(id: string, hash: string): string {
  return JSON.stringify([id, hash])
}

function recordSettledSendId(scope: string, send: SendIdentity & { text: string }): void {
  let settled = settledSendIdsByScope.get(scope)
  if (!settled) {
    settled = new Map<string, string>()
    settledSendIdsByScope.set(scope, settled)
  }
  settled.set(sendIdentity(send), legacyIdentity(send.id, draftTextHash(send.text)))
  trimSettled(settled)
}

function trimSettled(settled: Map<string, string>): void {
  while (settled.size > MAX_SETTLED_IDS_PER_SCOPE) {
    const oldest = settled.keys().next().value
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
  if (!legacy) {
    return key
  }
  const matches = legacy.legacyPayloadHash
    ? legacy.legacyPayloadHash === draftTextHash(send.text)
    : composeAnnotatedMessageText(legacy.composerText, legacy.annotations) === send.text
  return matches ? legacyKey : key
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
      // A legacy row has no session key. Keep its original identity across pruning and restarts.
      if (!record.kind) {
        record.legacyPayloadHash = originalHash(record)
      }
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
  recordSettledSendId(scope, send)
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
  entries: readonly MobileNativeChatSavedInFlightAnnotation[],
  cleared = false
): void {
  const settled = settledSendIdsByScope.get(scope)
  const legacySettled = new Set(settled?.values())
  const deleted = readDeletedAnnotationIds(scope)
  let changed = false
  for (const entry of entries) {
    const key = inFlightKey(scope, entry)
    if (
      settled?.has(sendIdentity(entry)) ||
      (!entry.kind &&
        legacySettled.size > 0 &&
        legacySettled.has(legacyIdentity(entry.id, originalHash(entry))))
    ) {
      changed = true
      continue
    }
    if (!records.has(key)) {
      const annotations = cleared ? [] : entry.annotations.filter((note) => !deleted?.has(note.id))
      const pruned = annotations.length !== entry.annotations.length
      changed ||= pruned
      records.set(key, {
        ...entry,
        scope,
        annotations,
        ...(pruned && !entry.kind ? { legacyPayloadHash: originalHash(entry) } : {}),
        referencedIds: new Set(entry.annotations.map((note) => note.id))
      })
    }
  }
  if (changed) {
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
        ...(record.legacyPayloadHash ? { legacyPayloadHash: record.legacyPayloadHash } : {}),
        kind: record.kind,
        sessionId: record.sessionId,
        composerText: record.composerText,
        annotations: record.annotations
      }
    ])
  }
  return byScope
}

export function moveInFlightSendAnnotations(from: string, to: string): void {
  for (const [id, record] of records) {
    if (record.scope === from) {
      records.delete(id)
      const key = inFlightKey(to, record)
      if (!records.has(key)) {
        records.set(key, { ...record, scope: to })
      }
    }
  }
  const previous = settledSendIdsByScope.get(from)
  if (previous) {
    const settled = new Map([...previous, ...(settledSendIdsByScope.get(to) ?? [])])
    trimSettled(settled)
    settledSendIdsByScope.set(to, settled)
    settledSendIdsByScope.delete(from)
  }
}

export function retireInFlightSendAnnotations(scope: string): void {
  settledSendIdsByScope.delete(scope)
  for (const [id, record] of records) {
    if (record.scope === scope) {
      records.delete(id)
    }
  }
}
