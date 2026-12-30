// COMPAT(mobile-annotations-legacy-slot): older shells without the device store keep annotations in page storage; remove once shells before v1.4.214 are refused.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { readLegacyChatRow, removeLegacyRecovery } from '../drafts/mobile-native-chat-recovery-row'
import type {
  DurableDraftRowBackend,
  WorkspaceDraftScope
} from '../../../../drafts/durable-draft-rows'
import { persistMirroredReadBack } from '../../../../storage/mirrored-storage-keys'
import {
  isSavedAnnotationsValue,
  MOBILE_NATIVE_CHAT_SAVED_ANNOTATIONS_VERSION,
  parseSavedAnnotations,
  type MobileNativeChatSavedTabAnnotations
} from './mobile-native-chat-saved-annotations'

const encodeLegacySlot = (value: unknown): string | null =>
  value === null ? null : JSON.stringify(value)

export type LegacySlotRead =
  | { readonly status: 'empty' }
  | {
      readonly status: 'ok'
      readonly raw: string
      readonly tabs: Map<string, MobileNativeChatSavedTabAnnotations>
    }
  | { readonly status: 'unsupported-version' }
  | { readonly status: 'read-error' }

export async function readLegacySlotRaw(
  key: string,
  workspace?: WorkspaceDraftScope
): Promise<LegacySlotRead> {
  let raw: string | null
  try {
    raw = await (workspace
      ? readLegacyChatRow(workspace, 'annotations', key)
      : AsyncStorage.getItem(key))
  } catch {
    return { status: 'read-error' }
  }
  if (raw === null || raw === '') {
    return { status: 'empty' }
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isSavedAnnotationsValue(parsed)) {
      return { status: 'unsupported-version' }
    }
    return { status: 'ok', raw, tabs: parseSavedAnnotations(parsed) }
  } catch {
    return { status: 'unsupported-version' }
  }
}

export function legacyBackend(key: string): DurableDraftRowBackend {
  return {
    read: async () => {
      const read = await readLegacySlotRaw(key)
      if (read.status === 'read-error' || read.status === 'unsupported-version') {
        return { ok: false }
      }
      return {
        ok: true,
        value: read.status === 'ok' ? JSON.parse(read.raw) : null
      }
    },
    write: async (value) => {
      const fitted = encodeLegacySlot(value)
      return (await persistMirroredReadBack(key, fitted)) === fitted
    }
  }
}

export const optimisticStorage =
  'optimisticWrites' in AsyncStorage && AsyncStorage.optimisticWrites === true
export const clearedLegacy = JSON.stringify({
  v: MOBILE_NATIVE_CHAT_SAVED_ANNOTATIONS_VERSION,
  tabs: {}
})

export async function tryClearLegacySlot(
  key: string,
  expected: string,
  workspace: WorkspaceDraftScope
): Promise<boolean> {
  const current = await readLegacySlotRaw(key, workspace)
  if (current.status !== 'ok' || current.raw !== expected) {
    return false
  }
  // An older shell can only see this slot. Leave it empty even if removal fails.
  try {
    if (expected !== clearedLegacy) {
      const after = await persistMirroredReadBack(key, clearedLegacy).catch(() =>
        AsyncStorage.getItem(key)
      )
      if (after !== expected && after !== clearedLegacy) {
        return false
      }
    }
    if (!(await removeLegacyRecovery(workspace, 'annotations'))) {
      return false
    }
    const readBack = await persistMirroredReadBack(key, null)
    return !optimisticStorage && readBack === null
  } catch {
    return false
  }
}
