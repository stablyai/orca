import AsyncStorage from '@react-native-async-storage/async-storage'
import { persistMirrored, subscribeMirroredKey } from '../../storage/mirrored-storage-keys'
import {
  encodeKittyModifiedEnter,
  TERMINAL_CSI_U_CTRL_ENTER_INPUT,
  TERMINAL_KITTY_ALT_ENTER_INPUT
} from '#shared/terminal/protocol/input-modes/terminal-modified-enter-encoding'

const CUSTOM_ACCESSORY_KEYS_STORAGE_KEY = 'orca:custom-accessory-keys'

export type CustomKey = {
  id: string
  label: string
  bytes: string
  enter: boolean
  kind?: 'combo' | 'text'
  visible?: boolean
}

function isCustomKey(value: unknown): value is CustomKey {
  return (
    typeof value === 'object' &&
    value !== null &&
    'id' in value &&
    typeof value.id === 'string' &&
    'label' in value &&
    typeof value.label === 'string' &&
    'bytes' in value &&
    typeof value.bytes === 'string' &&
    'enter' in value &&
    typeof value.enter === 'boolean' &&
    // Accept unknown future kind strings so older pages never drop newer keys on write.
    (!('kind' in value) || typeof value.kind === 'string') &&
    (!('visible' in value) || typeof value.visible === 'boolean')
  )
}

const LEGACY_SAVED_MODIFIED_ENTER = new Map<string, { legacy: string; encoded: string }>([
  ['Ctrl+Enter', { legacy: '\r', encoded: TERMINAL_CSI_U_CTRL_ENTER_INPUT }],
  ['Alt+Enter', { legacy: '\x1b\r', encoded: TERMINAL_KITTY_ALT_ENTER_INPUT }],
  ['Alt+Shift+Enter', { legacy: '\x1b\r', encoded: encodeKittyModifiedEnter(4) }],
  ['Ctrl+Shift+Enter', { legacy: '\r', encoded: encodeKittyModifiedEnter(6) }],
  ['Ctrl+Alt+Enter', { legacy: '\x1b\r', encoded: encodeKittyModifiedEnter(7) }],
  ['Ctrl+Alt+Shift+Enter', { legacy: '\x1b\r', encoded: encodeKittyModifiedEnter(8) }]
])

// Modified Enter keys saved before they had their own encodings stored CR or ESC CR;
// read them as the shortcut they name, leaving literal text shortcuts untouched.
function upgradeSavedModifiedEnter(key: CustomKey): CustomKey {
  if (key.kind === 'text') {
    return key
  }
  const upgrade = LEGACY_SAVED_MODIFIED_ENTER.get(key.label)
  return upgrade && key.bytes === upgrade.legacy ? { ...key, bytes: upgrade.encoded } : key
}

function parseStoredCustomKeys(raw: string | null): CustomKey[] {
  try {
    const parsed: unknown = JSON.parse(raw ?? '[]')
    return Array.isArray(parsed) ? parsed.filter(isCustomKey).map(upgradeSavedModifiedEnter) : []
  } catch {
    return []
  }
}

// Propagate read failures so writes cannot invent an empty baseline; malformed stored keys may be replaced.
async function readStoredCustomKeys(): Promise<CustomKey[]> {
  return parseStoredCustomKeys(await AsyncStorage.getItem(CUSTOM_ACCESSORY_KEYS_STORAGE_KEY))
}

// Accepted writes only; a read racing queued Settings writes can return an intermediate list.
export function subscribeStoredCustomKeys(listener: (keys: CustomKey[]) => void): () => void {
  return subscribeMirroredKey(CUSTOM_ACCESSORY_KEYS_STORAGE_KEY, (raw) =>
    listener(parseStoredCustomKeys(raw))
  )
}

export function loadCustomKeys(fallback: CustomKey[] = []): Promise<CustomKey[]> {
  return readStoredCustomKeys().catch(() => fallback)
}

function writeCustomKeys(keys: CustomKey[]): Promise<void> {
  // Persist before mirroring; page refusals must never update the accepted-value cache.
  return persistMirrored(CUSTOM_ACCESSORY_KEYS_STORAGE_KEY, JSON.stringify(keys))
}

// Serialize all list mutations so add/remove read the last accepted write.
let customKeysWriteTurn: Promise<unknown> = Promise.resolve()

function inCustomKeysWriteTurn<T>(write: () => Promise<T>): Promise<T> {
  const run = customKeysWriteTurn.then(write)
  customKeysWriteTurn = run.catch(() => {})
  return run
}

export function saveCustomKeys(keys: CustomKey[]): Promise<void> {
  return inCustomKeysWriteTurn(() => writeCustomKeys(keys))
}

export function updateStoredCustomKeys(
  change: (keys: CustomKey[]) => CustomKey[]
): Promise<CustomKey[]> {
  return inCustomKeysWriteTurn(async () => {
    const updated = change(await readStoredCustomKeys())
    await writeCustomKeys(updated)
    return updated
  })
}

// Resolve only after persistence so refused deletes cannot remove rows that reappear on reload.
export function removeCustomKey(id: string): Promise<CustomKey[]> {
  return updateStoredCustomKeys((keys) => keys.filter((key) => key.id !== id))
}
