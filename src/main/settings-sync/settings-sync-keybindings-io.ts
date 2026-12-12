import { randomBytes } from 'node:crypto'
import { chmod, mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { KeybindingService } from '../keybindings/keybinding-service'
import {
  createEmptyDocument,
  FILE_VERSION,
  isJsonObject,
  type JsonObject
} from '../keybindings/keybinding-file-parser'
import { isKeybindingActionId } from '../../shared/keybindings/definitions'
import { sanitizeKeybindingsPayload } from '../../shared/settings-sync/settings-sync-allowlist'
import { normalizeKeybindingValue } from '../../shared/settings-sync/settings-sync-sanitizers'
import { renameFileWithWindowsRetryAsync } from '../../shared/file-write/windows-retry-file-operations'
import { withoutByteOrderMark } from '../../shared/text/byte-order-mark'
import type { SettingsSyncKeybindingsPayload } from '../../shared/settings-sync/settings-sync-types'
import type { KeybindingFileSnapshot } from '../../shared/keybindings/types'

function hasErrnoCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code
}

function toStringArrayMap(
  overrides: Partial<Record<string, string[]>> | undefined
): Record<string, string[]> | undefined {
  if (!overrides) {
    return undefined
  }
  const out: Record<string, string[]> = {}
  for (const [key, value] of Object.entries(overrides)) {
    if (Array.isArray(value)) {
      out[key] = value
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function isUnsyncableOverrideValue(value: unknown): boolean {
  if (normalizeKeybindingValue(value) === null) {
    return true
  }
  // A comma-separated string encoding >8 chords is valid locally but exceeds sync chord caps.
  if (typeof value === 'string' && value.split(',').filter((part) => part.trim()).length > 8) {
    return true
  }
  return false
}

function preserveUnknownLocalActions(
  existingSection: unknown,
  nextKnown: Record<string, unknown> | undefined
): JsonObject {
  const out: JsonObject = {}
  if (nextKnown) {
    for (const [actionId, value] of Object.entries(nextKnown)) {
      out[actionId] = value
    }
  }
  if (isJsonObject(existingSection)) {
    // Preserved unknown v(N+1) action IDs AND valid local overrides exceeding sync caps (e.g. >8 chords)
    // take precedence over incoming values so sync never overwrites unsyncable local bindings.
    for (const [actionId, value] of Object.entries(existingSection)) {
      if (!isKeybindingActionId(actionId) || isUnsyncableOverrideValue(value)) {
        out[actionId] = value
      }
    }
  }
  return out
}

export type ReadSyncableKeybindingsResult =
  | {
      readonly ok: true
      readonly payload: SettingsSyncKeybindingsPayload | undefined
      readonly unsyncableActionPaths: string[]
    }
  | { readonly ok: false; readonly reason: 'unreadable' }

function collectUnsyncableActionPaths(
  bucket: 'common' | 'mac' | 'windows' | 'linux',
  rawMap: Record<string, string[]> | undefined
): string[] {
  if (!rawMap) {
    return []
  }
  const out: string[] = []
  for (const [actionId, value] of Object.entries(rawMap)) {
    if (isKeybindingActionId(actionId) && isUnsyncableOverrideValue(value)) {
      out.push(`keybindings.${bucket}:${actionId}`)
    }
  }
  return out
}

export function readSyncableKeybindings(
  keybindings: Pick<KeybindingService, 'getSnapshot'> | undefined
): ReadSyncableKeybindingsResult {
  if (!keybindings) {
    return { ok: true, payload: undefined, unsyncableActionPaths: [] }
  }
  const snapshot = keybindings.getSnapshot()
  if (
    snapshot.exists &&
    snapshot.diagnostics.some((diag) => diag.severity === 'error' && diag.code === 'readFailed')
  ) {
    return { ok: false, reason: 'unreadable' }
  }
  const common = toStringArrayMap(snapshot.commonOverrides)
  const mac = toStringArrayMap(snapshot.platformOverrides.darwin)
  const windows = toStringArrayMap(snapshot.platformOverrides.win32)
  const linux = toStringArrayMap(snapshot.platformOverrides.linux)
  const unsyncableActionPaths = [
    ...collectUnsyncableActionPaths('common', common),
    ...collectUnsyncableActionPaths('mac', mac),
    ...collectUnsyncableActionPaths('windows', windows),
    ...collectUnsyncableActionPaths('linux', linux)
  ]
  const payload = sanitizeKeybindingsPayload({
    ...(common ? { common } : {}),
    ...(mac ? { mac } : {}),
    ...(windows ? { windows } : {}),
    ...(linux ? { linux } : {})
  })
  return { ok: true, payload, unsyncableActionPaths }
}

export async function writeSyncedKeybindings(
  keybindings: Pick<KeybindingService, 'getPath' | 'reload'> | undefined,
  payload: SettingsSyncKeybindingsPayload
): Promise<KeybindingFileSnapshot | null> {
  if (!keybindings) {
    return null
  }
  const filePath = keybindings.getPath()
  let baseDoc: JsonObject
  try {
    const raw = await readFile(filePath, 'utf8')
    const parsed: unknown = JSON.parse(withoutByteOrderMark(raw))
    if (!isJsonObject(parsed)) {
      return null
    }
    baseDoc = { ...parsed }
  } catch (error) {
    if (hasErrnoCode(error, 'ENOENT')) {
      baseDoc = createEmptyDocument()
    } else {
      return null
    }
  }

  const sanitized = sanitizeKeybindingsPayload(payload) ?? {}
  const existingPlatforms = isJsonObject(baseDoc.platforms) ? baseDoc.platforms : {}
  // Fold legacy root-level action overrides into keybindings so rewriting into v1 never orphans them.
  const legacyRootBindings: JsonObject = {}
  const preservedRootFields: JsonObject = {}
  for (const [k, v] of Object.entries(baseDoc)) {
    if (k === 'version' || k === 'keybindings' || k === 'platforms') {
      continue
    }
    if (isKeybindingActionId(k)) {
      legacyRootBindings[k] = v
    } else {
      preservedRootFields[k] = v
    }
  }
  const existingCommon: JsonObject = {
    ...legacyRootBindings,
    ...(isJsonObject(baseDoc.keybindings) ? baseDoc.keybindings : {})
  }
  const nextDoc: JsonObject = {
    ...preservedRootFields,
    version: FILE_VERSION,
    keybindings: preserveUnknownLocalActions(existingCommon, sanitized.common),
    platforms: {
      ...existingPlatforms,
      darwin: preserveUnknownLocalActions(existingPlatforms.darwin, sanitized.mac),
      linux: preserveUnknownLocalActions(existingPlatforms.linux, sanitized.linux),
      win32: preserveUnknownLocalActions(existingPlatforms.win32, sanitized.windows)
    }
  }

  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 })
  const tempPath = `${filePath}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`
  try {
    await writeFile(tempPath, `${JSON.stringify(nextDoc, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
      flag: 'wx'
    })
    if (process.platform !== 'win32') {
      await chmod(tempPath, 0o600).catch(() => undefined)
    }
    await renameFileWithWindowsRetryAsync(tempPath, filePath)
  } catch (error) {
    await unlink(tempPath).catch(() => undefined)
    throw error
  }
  return keybindings.reload()
}
