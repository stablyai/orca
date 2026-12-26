import { botFolderId, botFolderKey, isBotFolderKey } from '#shared/bots/folders/bot-folder-tree'

export const storedFolderKeyNamespace = '\u0000orca.botSidebarFolders.'
// Old desktop saves unknown keys. Its mobile mirror excludes keys longer than 256.
const childPrefix = `${storedFolderKeyNamespace}v2:`.padEnd(257, '.')
const slotsPrefix = `${storedFolderKeyNamespace}slots.v1:`.padEnd(257, '.')

function readSlots(raw: string): Map<string, number> {
  const slots = new Map<string, number>()
  try {
    const value: unknown = JSON.parse(raw)
    if (!Array.isArray(value)) {
      return slots
    }
    for (const item of value) {
      if (!Array.isArray(item) || item.length !== 2) {
        continue
      }
      const [id, slot]: unknown[] = item
      if (
        typeof id === 'string' &&
        id &&
        typeof slot === 'number' &&
        Number.isSafeInteger(slot) &&
        slot >= 0
      ) {
        slots.set(botFolderKey(id), slot)
      }
    }
  } catch {}
  return slots
}

function restoreSlots(keys: string[], raw: string | undefined): string[] {
  if (raw === undefined) {
    return keys
  }
  const slots = readSlots(raw)
  const members = keys.filter((key) => !slots.has(key))
  const children = new Map<number, string[]>()
  for (const key of keys) {
    const slot = slots.get(key)
    if (slot !== undefined) {
      const at = Math.min(slot, members.length)
      const bucket = children.get(at) ?? []
      bucket.push(key)
      children.set(at, bucket)
    }
  }
  return [
    ...members.flatMap((key, index) => [...(children.get(index) ?? []), key]),
    ...(children.get(members.length) ?? [])
  ]
}

export function decodeStoredFolderKeys(value: unknown): {
  keys: string[]
  hasInlineLinks: boolean
} {
  let hasInlineLinks = false
  let slots: string | undefined
  const keys = Array.isArray(value)
    ? value.flatMap((key: unknown) => {
        if (typeof key !== 'string' || !key) {
          return []
        }
        if (key.startsWith(childPrefix)) {
          const id = key.slice(childPrefix.length)
          return id ? [botFolderKey(id)] : []
        }
        if (key.startsWith(storedFolderKeyNamespace)) {
          if (key.startsWith(slotsPrefix)) {
            slots ??= key.slice(slotsPrefix.length)
          }
          return []
        }
        hasInlineLinks ||= isBotFolderKey(key)
        return [key]
      })
    : []
  return { keys: restoreSlots(keys, slots), hasInlineLinks }
}

export function encodeStoredFolderKeys(keys: readonly string[]): string[] {
  const slots: [string, number][] = []
  let direct = 0
  const stored = keys.map((key) => {
    const child = botFolderId(key)
    if (child === undefined) {
      direct++
      return key
    }
    slots.push([child, direct])
    return `${childPrefix}${child}`
  })
  if (direct && slots.length) {
    stored.push(slotsPrefix + JSON.stringify(slots))
  }
  return stored
}
