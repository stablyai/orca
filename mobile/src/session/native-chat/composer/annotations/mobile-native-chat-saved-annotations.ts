import { sendIdentity, type SendIdentity } from '../delivery/mobile-native-chat-send-key'
import {
  consumeSubmittedMobileAnnotations,
  parseMobileNativeChatDraftAnnotations,
  type MobileNativeChatDraftAnnotation
} from './mobile-native-chat-annotations'

// Versioned envelope stored in its own workspace slot, isolated from the main chat draft row.
export const MOBILE_NATIVE_CHAT_SAVED_ANNOTATIONS_VERSION = 1 as const

export type MobileNativeChatSavedInFlightAnnotation = SendIdentity & {
  readonly composerText: string
  readonly legacyPayloadHash?: string
  readonly annotations: readonly MobileNativeChatDraftAnnotation[]
}

export type MobileNativeChatSavedTabAnnotations = {
  readonly sessionId?: string
  readonly annotations: readonly MobileNativeChatDraftAnnotation[]
  readonly inFlight?: readonly MobileNativeChatSavedInFlightAnnotation[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseSavedInFlightAnnotations(value: unknown): MobileNativeChatSavedInFlightAnnotation[] {
  if (!Array.isArray(value)) {
    return []
  }
  const seen = new Set<string>()
  const parsed: MobileNativeChatSavedInFlightAnnotation[] = []
  for (const item of value) {
    if (!isRecord(item) || typeof item.id !== 'string' || !item.id.trim()) {
      continue
    }
    if (
      (item.kind !== undefined && item.kind !== 'terminal' && item.kind !== 'structured') ||
      (item.sessionId != null && typeof item.sessionId !== 'string')
    ) {
      continue
    }
    const identity: SendIdentity = {
      id: item.id,
      ...(item.kind ? { kind: item.kind, sessionId: item.sessionId ?? null } : {})
    }
    const key = sendIdentity(identity)
    if (seen.has(key)) {
      continue
    }
    const annotations = parseMobileNativeChatDraftAnnotations(item.annotations)
    const composerText = typeof item.composerText === 'string' ? item.composerText : null
    if (annotations.length === 0 && composerText === null) {
      continue
    }
    seen.add(key)
    parsed.push({
      ...identity,
      ...(!identity.kind &&
      typeof item.legacyPayloadHash === 'string' &&
      /^[a-f0-9]{16}$/.test(item.legacyPayloadHash)
        ? { legacyPayloadHash: item.legacyPayloadHash }
        : {}),
      composerText: composerText ?? '',
      annotations
    })
  }
  return parsed
}

export function isSavedAnnotationsValue(
  value: unknown
): value is Record<string, unknown> & { tabs: Record<string, unknown> } {
  return (
    isRecord(value) &&
    value.v === MOBILE_NATIVE_CHAT_SAVED_ANNOTATIONS_VERSION &&
    isRecord(value.tabs)
  )
}

export type LegacyAnnotationsState =
  | { legacyClearPending: true; legacyHash?: string }
  | { legacyUnread: readonly string[] }

export function legacyAnnotationsState(value: unknown): LegacyAnnotationsState | undefined {
  if (!isRecord(value) || value.v !== MOBILE_NATIVE_CHAT_SAVED_ANNOTATIONS_VERSION) {
    return undefined
  }
  if (value.legacyClearPending === true) {
    return {
      legacyClearPending: true,
      ...(typeof value.legacyHash === 'string' ? { legacyHash: value.legacyHash } : {})
    }
  }
  return Array.isArray(value.legacyUnread)
    ? { legacyUnread: value.legacyUnread.filter((id): id is string => typeof id === 'string') }
    : undefined
}

export function isSavedTabAnnotationsKept(entry: MobileNativeChatSavedTabAnnotations): boolean {
  return entry.annotations.length > 0 || (entry.inFlight?.length ?? 0) > 0
}

export function parseSavedAnnotations(
  value: unknown
): Map<string, MobileNativeChatSavedTabAnnotations> {
  const saved = new Map<string, MobileNativeChatSavedTabAnnotations>()
  if (!isSavedAnnotationsValue(value)) {
    return saved
  }
  for (const [tabId, entry] of Object.entries(value.tabs)) {
    if (!isRecord(entry)) {
      continue
    }
    const annotations = parseMobileNativeChatDraftAnnotations(entry.annotations)
    const inFlight = parseSavedInFlightAnnotations(entry.inFlight)
    const parsed: MobileNativeChatSavedTabAnnotations = {
      ...(typeof entry.sessionId === 'string' ? { sessionId: entry.sessionId } : {}),
      annotations,
      ...(inFlight.length > 0 ? { inFlight } : {})
    }
    if (isSavedTabAnnotationsKept(parsed)) {
      saved.set(tabId, parsed)
    }
  }
  return saved
}

export function buildMobileNativeChatSavedTabAnnotations(input: {
  annotations: readonly MobileNativeChatDraftAnnotation[]
  inFlight: readonly MobileNativeChatSavedInFlightAnnotation[]
}): MobileNativeChatSavedTabAnnotations | null {
  // Annotations riding an in-flight send are saved with that send, not twice.
  const sending = input.inFlight.flatMap((send) => send.annotations)
  const annotations =
    sending.length > 0
      ? consumeSubmittedMobileAnnotations(input.annotations, sending)
      : input.annotations
  const entry: MobileNativeChatSavedTabAnnotations = {
    annotations,
    ...(input.inFlight.length > 0 ? { inFlight: input.inFlight } : {})
  }
  return isSavedTabAnnotationsKept(entry) ? entry : null
}

export function savedAnnotationsValue(
  tabs: ReadonlyMap<string, MobileNativeChatSavedTabAnnotations>,
  legacy?: LegacyAnnotationsState
): unknown {
  if (tabs.size === 0 && !legacy) {
    return null
  }
  return {
    v: MOBILE_NATIVE_CHAT_SAVED_ANNOTATIONS_VERSION,
    tabs: Object.fromEntries(tabs),
    ...legacy
  }
}

/** Two-phase packing: reserves budget for all tabs' in-flight metadata first, then fills loose draft annotations. */
export function fitSavedAnnotations<Encoded>(
  value: unknown,
  encode: (value: unknown) => Encoded,
  fits: (encoded: Encoded) => boolean
): Encoded {
  const options = legacyAnnotationsState(value)
  const tabs = parseSavedAnnotations(value)
  const whole = encode(savedAnnotationsValue(tabs, options))
  if (tabs.size === 0 || fits(whole)) {
    return whole
  }
  const kept = new Map<string, MobileNativeChatSavedTabAnnotations>()

  // Phase 1: prioritize in-flight metadata across every tab so active sends survive cold restart.
  for (const [tabId, entry] of tabs) {
    if (!entry.inFlight?.length) {
      continue
    }
    kept.set(tabId, { sessionId: entry.sessionId, annotations: [], inFlight: entry.inFlight })
    if (fits(encode(savedAnnotationsValue(kept, options)))) {
      continue
    }
    kept.delete(tabId)
    const fittedInFlight: MobileNativeChatSavedInFlightAnnotation[] = []
    for (const send of entry.inFlight) {
      fittedInFlight.push(send)
      kept.set(tabId, {
        sessionId: entry.sessionId,
        annotations: [],
        inFlight: [...fittedInFlight]
      })
      if (!fits(encode(savedAnnotationsValue(kept, options)))) {
        fittedInFlight.pop()
        if (fittedInFlight.length > 0) {
          kept.set(tabId, {
            sessionId: entry.sessionId,
            annotations: [],
            inFlight: [...fittedInFlight]
          })
        } else {
          kept.delete(tabId)
        }
        break
      }
    }
  }

  // Keep small batches intact before trimming an oversized tab to the remaining budget.
  const batches = [...tabs].map(([tabId, entry]) => ({
    tabId,
    entry,
    size: JSON.stringify(entry.annotations).length
  }))
  for (const { tabId, entry } of batches.sort((a, b) => a.size - b.size)) {
    if (entry.annotations.length === 0) {
      continue
    }
    const existing = kept.get(tabId)
    const inFlight = existing?.inFlight
    kept.set(tabId, {
      sessionId: entry.sessionId,
      annotations: entry.annotations,
      ...(inFlight?.length ? { inFlight } : {})
    })
    if (fits(encode(savedAnnotationsValue(kept, options)))) {
      continue
    }
    let count = 0
    let upper = entry.annotations.length
    while (count + 1 < upper) {
      const middle = Math.floor((count + upper) / 2)
      kept.set(tabId, {
        sessionId: entry.sessionId,
        annotations: entry.annotations.slice(0, middle),
        ...(inFlight?.length ? { inFlight } : {})
      })
      if (fits(encode(savedAnnotationsValue(kept, options)))) {
        count = middle
      } else {
        upper = middle
      }
    }
    const fittedNotes = entry.annotations.slice(0, count)
    if (fittedNotes.length > 0 || inFlight?.length) {
      kept.set(tabId, {
        sessionId: entry.sessionId,
        annotations: fittedNotes,
        ...(inFlight?.length ? { inFlight } : {})
      })
    } else {
      kept.delete(tabId)
    }
  }
  return encode(savedAnnotationsValue(kept, options))
}
