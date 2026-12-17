import AsyncStorage from '@react-native-async-storage/async-storage'
import { deleteSecretKey } from './terminal-secret-keys'
import { persistMirroredReadBack, subscribeMirroredKey } from '../../storage/mirrored-storage-keys'
import {
  TERMINAL_CSI_U_CTRL_ENTER_INPUT,
  TERMINAL_KITTY_ALT_ENTER_INPUT
} from '../../../../src/shared/terminal/protocol/input-modes/terminal-modified-enter-encoding'

const CUSTOM_ACCESSORY_KEYS_STORAGE_KEY = 'orca:custom-accessory-keys'

export type CustomKey = {
  id: string
  label: string
  // Empty for secret keys: their text lives only in the auth-bound native store.
  bytes: string
  enter: boolean
  visible?: boolean
  secret?: boolean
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
    (!('visible' in value) || typeof value.visible === 'boolean') &&
    (!('secret' in value) || typeof value.secret === 'boolean')
  )
}

// Ctrl+Enter and Alt+Enter keys saved before they had their own encodings stored CR and ESC CR;
// read them as the shortcut they name.
function upgradeSavedModifiedEnter(key: CustomKey): CustomKey {
  if (key.label === 'Ctrl+Enter' && key.bytes === '\r') {
    return { ...key, bytes: TERMINAL_CSI_U_CTRL_ENTER_INPUT }
  }
  if (key.label === 'Alt+Enter' && key.bytes === '\x1b\r') {
    return { ...key, bytes: TERMINAL_KITTY_ALT_ENTER_INPUT }
  }
  return key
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
export async function readStoredCustomKeys(): Promise<CustomKey[]> {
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

async function writeCustomKeys(keys: CustomKey[]): Promise<void> {
  // Persist before mirroring; page refusals must never update the accepted-value cache.
  const serialized = JSON.stringify(keys)
  const stored = await persistMirroredReadBack(CUSTOM_ACCESSORY_KEYS_STORAGE_KEY, serialized)
  if (stored !== serialized) {
    throw new Error('Custom key changes were not persisted')
  }
}

// Serialize all list mutations so add/remove read the last accepted write.
let customKeysWriteTurn: Promise<unknown> = Promise.resolve()

function inCustomKeysWriteTurn<T>(write: () => Promise<T>): Promise<T> {
  const run = customKeysWriteTurn.then(write)
  customKeysWriteTurn = run.catch(() => {})
  return run
}

export type CustomKeySettingsChange = CustomKey[] | { removeId: string }

export async function saveCustomKeys(change: CustomKeySettingsChange): Promise<void> {
  if (!Array.isArray(change)) {
    await removeCustomKey(change.removeId)
    return
  }
  // A layout snapshot owns order and visibility only. The modal may have added a key since.
  await updateStoredCustomKeys((current) => {
    const byId = new Map(current.map((key) => [key.id, key]))
    const ordered: CustomKey[] = []
    for (const { id, visible } of change) {
      const key = byId.get(id)
      if (key) {
        ordered.push({ ...key, visible })
        byId.delete(id)
      }
    }
    return [...ordered, ...byId.values()]
  })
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

export function removeCustomKey(id: string): Promise<CustomKey[]> {
  return inCustomKeysWriteTurn(async () => {
    const keys = await readStoredCustomKeys()
    const updated = keys.filter((key) => key.id !== id)
    await writeCustomKeys(updated)
    if (keys.some((key) => key.id === id && key.secret)) {
      await deleteSecretKey(id)
    }
    return updated
  })
}
