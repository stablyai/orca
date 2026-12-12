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
import { sanitizeKeybindingsPayload } from '../../shared/settings-sync/settings-sync-allowlist'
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

export type ReadSyncableKeybindingsResult =
  | { readonly ok: true; readonly payload: SettingsSyncKeybindingsPayload | undefined }
  | { readonly ok: false; readonly reason: 'unreadable' }

/**
 * Reads cross-platform keybinding buckets from KeybindingService's in-memory snapshot so
 * debounced sync checks perform zero synchronous disk reads. Refuses to treat an unreadable
 * user file as empty so syntax errors never wipe cloud keybindings.
 */
export function readSyncableKeybindings(
  keybindings: Pick<KeybindingService, 'getSnapshot'> | undefined
): ReadSyncableKeybindingsResult {
  if (!keybindings) {
    return { ok: true, payload: undefined }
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
  const payload = sanitizeKeybindingsPayload({
    ...(common ? { common } : {}),
    ...(mac ? { mac } : {}),
    ...(windows ? { windows } : {}),
    ...(linux ? { linux } : {})
  })
  return { ok: true, payload }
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
      // Never overwrite an unreadable user-owned keybindings file.
      return null
    }
    baseDoc = { ...parsed }
  } catch (error) {
    if (hasErrnoCode(error, 'ENOENT')) {
      baseDoc = createEmptyDocument()
    } else {
      // Syntax error or permission error on existing user file: fail safe without overwriting.
      return null
    }
  }

  const sanitized = sanitizeKeybindingsPayload(payload) ?? {}
  const nextDoc: JsonObject = {
    version: FILE_VERSION,
    ...(typeof baseDoc.$schema === 'string' ? { $schema: baseDoc.$schema } : {}),
    ...(isJsonObject(baseDoc.migrations) ? { migrations: baseDoc.migrations } : {}),
    keybindings: sanitized.common ?? {},
    platforms: {
      darwin: sanitized.mac ?? {},
      linux: sanitized.linux ?? {},
      win32: sanitized.windows ?? {}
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
