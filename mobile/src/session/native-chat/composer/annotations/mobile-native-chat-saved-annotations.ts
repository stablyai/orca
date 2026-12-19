import {
  consumeSubmittedMobileAnnotations,
  parseMobileNativeChatDraftAnnotations,
  type MobileNativeChatDraftAnnotation
} from './mobile-native-chat-annotations'

// Versioned envelope stored in its own workspace slot, isolated from the main chat draft row.
export const MOBILE_NATIVE_CHAT_SAVED_ANNOTATIONS_VERSION = 1 as const

export type MobileNativeChatSavedInFlightAnnotation = {
  readonly id: string
  readonly composerText: string
  readonly annotations: readonly MobileNativeChatDraftAnnotation[]
}

export type MobileNativeChatSavedTabAnnotations = {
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
    const id = item.id.trim()
    if (seen.has(id)) {
      continue
    }
    const annotations = parseMobileNativeChatDraftAnnotations(item.annotations)
    const composerText = typeof item.composerText === 'string' ? item.composerText : null
    if (annotations.length === 0 && composerText === null) {
      continue
    }
    seen.add(id)
    parsed.push({
      id,
      composerText: composerText ?? '',
      annotations
    })
  }
  return parsed
}

export function isUnsupportedSavedAnnotationsVersion(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.v === 'number' &&
    Number.isFinite(value.v) &&
    value.v > MOBILE_NATIVE_CHAT_SAVED_ANNOTATIONS_VERSION
  )
}

export function hasSavedAnnotationsLegacyClearPending(value: unknown): boolean {
  return (
    isRecord(value) &&
    value.v === MOBILE_NATIVE_CHAT_SAVED_ANNOTATIONS_VERSION &&
    value.legacyClearPending === true
  )
}

export function isSavedTabAnnotationsKept(entry: MobileNativeChatSavedTabAnnotations): boolean {
  return entry.annotations.length > 0 || (entry.inFlight?.length ?? 0) > 0
}

export function parseSavedAnnotations(
  value: unknown
): Map<string, MobileNativeChatSavedTabAnnotations> {
  const saved = new Map<string, MobileNativeChatSavedTabAnnotations>()
  if (
    !isRecord(value) ||
    value.v !== MOBILE_NATIVE_CHAT_SAVED_ANNOTATIONS_VERSION ||
    !isRecord(value.tabs)
  ) {
    return saved
  }
  for (const [tabId, entry] of Object.entries(value.tabs)) {
    if (!isRecord(entry)) {
      continue
    }
    const annotations = parseMobileNativeChatDraftAnnotations(entry.annotations)
    const inFlight = parseSavedInFlightAnnotations(entry.inFlight)
    const parsed: MobileNativeChatSavedTabAnnotations = {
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
  options?: { readonly legacyClearPending?: boolean }
): unknown {
  const legacyClearPending = options?.legacyClearPending === true
  if (tabs.size === 0 && !legacyClearPending) {
    return null
  }
  return {
    v: MOBILE_NATIVE_CHAT_SAVED_ANNOTATIONS_VERSION,
    tabs: Object.fromEntries(tabs),
    ...(legacyClearPending ? { legacyClearPending: true } : {})
  }
}

/** Two-phase packing: reserves budget for all tabs' in-flight metadata first, then fills loose draft annotations. */
export function fitSavedAnnotations<Encoded>(
  value: unknown,
  encode: (value: unknown) => Encoded,
  fits: (encoded: Encoded) => boolean
): Encoded {
  const options = hasSavedAnnotationsLegacyClearPending(value)
    ? { legacyClearPending: true }
    : undefined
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
    kept.set(tabId, { annotations: [], inFlight: entry.inFlight })
    if (fits(encode(savedAnnotationsValue(kept, options)))) {
      continue
    }
    kept.delete(tabId)
    const fittedInFlight: MobileNativeChatSavedInFlightAnnotation[] = []
    for (const send of entry.inFlight) {
      fittedInFlight.push(send)
      kept.set(tabId, { annotations: [], inFlight: [...fittedInFlight] })
      if (!fits(encode(savedAnnotationsValue(kept, options)))) {
        fittedInFlight.pop()
        if (fittedInFlight.length > 0) {
          kept.set(tabId, { annotations: [], inFlight: [...fittedInFlight] })
        } else {
          kept.delete(tabId)
        }
        break
      }
    }
  }

  // Phase 2: pack loose draft annotations into the remaining quota, prefix-trimming oversized tabs.
  for (const [tabId, entry] of tabs) {
    if (entry.annotations.length === 0) {
      continue
    }
    const existing = kept.get(tabId)
    const inFlight = existing?.inFlight
    kept.set(tabId, {
      annotations: entry.annotations,
      ...(inFlight?.length ? { inFlight } : {})
    })
    if (fits(encode(savedAnnotationsValue(kept, options)))) {
      continue
    }
    const fittedNotes: MobileNativeChatDraftAnnotation[] = []
    for (const note of entry.annotations) {
      fittedNotes.push(note)
      kept.set(tabId, {
        annotations: [...fittedNotes],
        ...(inFlight?.length ? { inFlight } : {})
      })
      if (!fits(encode(savedAnnotationsValue(kept, options)))) {
        fittedNotes.pop()
        break
      }
    }
    if (fittedNotes.length > 0 || inFlight?.length) {
      kept.set(tabId, {
        annotations: [...fittedNotes],
        ...(inFlight?.length ? { inFlight } : {})
      })
    } else {
      kept.delete(tabId)
    }
  }
  return encode(savedAnnotationsValue(kept, options))
}
