import AsyncStorage from '@react-native-async-storage/async-storage'
import type { DurableDraftRowBackend } from '../../../../drafts/durable-draft-rows'
import { PAGE_STORAGE_MAX_VALUE_CHARS } from '../../../../mobile-web-shell/page-storage/page-storage-keys'
import { persistMirroredReadBack } from '../../../../storage/mirrored-storage-keys'
import {
  decodeGzipJsonBytes,
  gzipJsonStringWithinCap
} from '../../../../device-store/device-store-value-codec'
import { remainingUnmigratedLegacyDrafts } from './mobile-native-chat-saved-draft-fit'
import type {
  ClearedTextSnapshot,
  PersistedDraftTracker
} from './mobile-native-chat-persisted-draft-tracker'
import {
  parseSavedDrafts,
  savedDraftsValue,
  type MobileNativeChatSavedDraft
} from './mobile-native-chat-saved-drafts'

// Valid JSON never starts with 'gz14:'; values over the 16k char cap pack gzip bytes at 14 bits/char in U+4E00..U+8DFF while smaller values stay plain JSON.
const LEGACY_COMPRESSED_PREFIX = 'gz14:'
const PACK14_BASE = 0x4e00
const PACK14_MASK = 0x3fff
const LEGACY_MAX_PACKED_BYTES = Math.floor((PAGE_STORAGE_MAX_VALUE_CHARS * 14) / 8)
const LEGACY_MAX_INFLATED_BYTES = 512 * 1024

function encodeBytes14(bytes: Uint8Array): string {
  const out: string[] = []
  let bits = 0
  let bitCount = 0
  for (let index = 0; index < bytes.length; index += 1) {
    bits = (bits << 8) | bytes[index]!
    bitCount += 8
    if (bitCount >= 14) {
      bitCount -= 14
      out.push(String.fromCharCode(PACK14_BASE + (bits >>> bitCount)))
      bits &= (1 << bitCount) - 1
    }
  }
  if (bitCount > 0) {
    out.push(String.fromCharCode(PACK14_BASE + ((bits << (14 - bitCount)) & PACK14_MASK)))
  }
  return out.join('')
}

function decodeBytes14(packed: string, byteLength: number): Uint8Array | null {
  if (!Number.isSafeInteger(byteLength) || byteLength < 0 || byteLength > LEGACY_MAX_PACKED_BYTES) {
    return null
  }
  if (packed.length !== Math.ceil((byteLength * 8) / 14)) {
    return null
  }
  const out = new Uint8Array(byteLength)
  let bits = 0
  let bitCount = 0
  let offset = 0
  for (let index = 0; index < packed.length; index += 1) {
    const chunk = packed.charCodeAt(index) - PACK14_BASE
    if (chunk < 0 || chunk > PACK14_MASK) {
      return null
    }
    bits = (bits << 14) | chunk
    bitCount += 14
    while (bitCount >= 8 && offset < byteLength) {
      bitCount -= 8
      out[offset] = (bits >>> bitCount) & 0xff
      bits &= (1 << bitCount) - 1
      offset += 1
    }
  }
  return offset === byteLength && bits === 0 ? out : null
}

export const encodeLegacySlot = (value: unknown): string | null => {
  if (value === null) {
    return null
  }
  const json = JSON.stringify(value)
  if (json.length <= PAGE_STORAGE_MAX_VALUE_CHARS) {
    return json
  }
  // Enforce the same inflated byte budget as the reader so a saved slot never vanishes on reopen.
  const gzipped = gzipJsonStringWithinCap(json, LEGACY_MAX_INFLATED_BYTES, 6)
  if (!gzipped) {
    return json
  }
  const compressed = `${LEGACY_COMPRESSED_PREFIX}${gzipped.length}:${encodeBytes14(gzipped)}`
  return compressed.length < json.length ? compressed : json
}

export function decodeLegacySlotRaw(raw: string | null): unknown {
  if (!raw) {
    return null
  }
  if (raw.startsWith(LEGACY_COMPRESSED_PREFIX)) {
    const sep = raw.indexOf(':', LEGACY_COMPRESSED_PREFIX.length)
    const lengthText = sep === -1 ? '' : raw.slice(LEGACY_COMPRESSED_PREFIX.length, sep)
    if (!/^\d{1,5}$/.test(lengthText)) {
      return null
    }
    const bytes = decodeBytes14(raw.slice(sep + 1), Number(lengthText))
    return bytes ? decodeGzipJsonBytes(bytes, LEGACY_MAX_INFLATED_BYTES) : null
  }
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

export function fitsLegacyDraftSlot(candidate: unknown): boolean {
  return (encodeLegacySlot(candidate)?.length ?? 0) <= PAGE_STORAGE_MAX_VALUE_CHARS
}

export function legacyDraftSlotPrimary(key: string): DurableDraftRowBackend {
  return {
    read: async () => {
      try {
        return { ok: true, value: decodeLegacySlotRaw(await AsyncStorage.getItem(key)) }
      } catch {
        return { ok: false }
      }
    },
    write: async (value) => {
      const encoded = encodeLegacySlot(value)
      return persistMirroredReadBack(key, encoded).then(
        (stored) => stored === encoded,
        () => false
      )
    }
  }
}

export function pruneUnmigratedLegacyDrafts(
  state: {
    tracker: PersistedDraftTracker
    unmigratedLegacy: Map<string, MobileNativeChatSavedDraft> | null
    legacyPruneChain: Promise<void>
  },
  legacyKey: string,
  seq: number,
  value: unknown,
  kept: ReadonlyMap<string, MobileNativeChatSavedDraft>,
  clearedText: ClearedTextSnapshot
): Promise<void> {
  if (!state.unmigratedLegacy) {
    return Promise.resolve()
  }
  const run = async (): Promise<void> => {
    if (!state.unmigratedLegacy || !state.tracker.isCurrentCommit(seq)) {
      return
    }
    const remaining = remainingUnmigratedLegacyDrafts(
      state.unmigratedLegacy,
      state.tracker.movedTabs(),
      value,
      kept,
      clearedText
    )
    const nextLegacy = encodeLegacySlot(savedDraftsValue(remaining))
    try {
      if (
        (await persistMirroredReadBack(legacyKey, nextLegacy)) === nextLegacy &&
        state.tracker.isCurrentCommit(seq)
      ) {
        state.unmigratedLegacy = remaining.size > 0 ? remaining : null
        state.tracker.clearObservedClears(clearedText.seq)
      }
    } catch {
      // Retry legacy cleanup on the next successful device-store save.
    }
  }
  state.legacyPruneChain = state.legacyPruneChain.then(run, run)
  return state.legacyPruneChain
}

export async function readLegacySlot(
  key: string
): Promise<Map<string, MobileNativeChatSavedDraft>> {
  return parseSavedDrafts(decodeLegacySlotRaw(await AsyncStorage.getItem(key)))
}
