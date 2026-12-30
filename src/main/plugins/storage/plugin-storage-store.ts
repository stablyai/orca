import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { renameFileWithWindowsRetry } from '#shared/file-write/windows-retry-file-operations'
import { isPlainRecord } from '#shared/validation/plain-record'
import { writeSecureFile } from '../../../shared/secure-storage/secure-file'
import { isQualifiedPluginKey } from '../../../shared/plugins/frames/plugin-tab-key'
import {
  PLUGIN_STORAGE_KEY_LIMIT,
  PLUGIN_STORAGE_TOTAL_MAX_BYTES,
  PLUGIN_STORAGE_VALUE_MAX_BYTES
} from '../../../shared/plugins/workers/plugin-host-api-storage-schemas'
import type { PluginJsonValue } from '../../../shared/plugins/workers/plugin-host-api-storage-schemas'

// Keep plugin data/settings in separate qualified-key files (adapted from community PR #5801).

const UNREADABLE_STORE_ERROR = 'storage file exists but could not be read; refusing to overwrite it'

export function pluginDataDir(pluginsDataDir: string, qualifiedKey: string): string {
  if (!isQualifiedPluginKey(qualifiedKey)) {
    throw new Error(`unsafe plugin key: ${qualifiedKey}`)
  }
  return join(pluginsDataDir, qualifiedKey)
}

/** One JSON file of a plugin's data. A corrupt one reads as empty and is kept aside by the next write. */
export class PluginStoreFile<T> {
  constructor(
    private readonly filePath: string,
    private readonly empty: () => T,
    private readonly isValid: (parsed: unknown) => parsed is T,
    private readonly isFromNewerOrca: (parsed: unknown) => boolean = () => false
  ) {}

  /** Null means unreadable, never empty. */
  read(): { held: T; corrupt: boolean } | null {
    let contents: string
    try {
      const stat = statSync(this.filePath, { throwIfNoEntry: false })
      if (!stat || stat.size === 0) {
        return { held: this.empty(), corrupt: false }
      }
      if (stat.size > PLUGIN_STORAGE_TOTAL_MAX_BYTES) {
        // Oversize is as unprovable as a read denial: the keys beyond the cap are still in the file.
        return null
      }
      contents = readFileSync(this.filePath, 'utf8')
    } catch {
      return null
    }
    try {
      const parsed: unknown = JSON.parse(contents)
      if (this.isValid(parsed)) {
        return { held: parsed, corrupt: false }
      }
      if (this.isFromNewerOrca(parsed)) {
        return null
      }
    } catch {
      // Malformed JSON is corrupt, like a wrong root.
    }
    return { held: this.empty(), corrupt: true }
  }

  /** False, with nothing written, when the corrupt file could not be kept aside. */
  write(contents: string, corrupt: boolean): boolean {
    if (corrupt) {
      try {
        renameFileWithWindowsRetry(this.filePath, `${this.filePath}.corrupt-${Date.now()}`)
      } catch {
        return false
      }
    }
    writeSecureFile(this.filePath, contents)
    return true
  }
}

function isKvRecord(parsed: unknown): parsed is Record<string, PluginJsonValue> {
  return isPlainRecord(parsed)
}

export type PluginKvWriteResult = { ok: true } | { ok: false; error: string }

export class PluginKvStore {
  private readonly file: PluginStoreFile<Record<string, PluginJsonValue>>

  constructor(
    pluginsDataDir: string,
    qualifiedKey: string,
    fileName: 'storage.json' | 'settings.json' | 'panel-state.json'
  ) {
    this.file = new PluginStoreFile(
      join(pluginDataDir(pluginsDataDir, qualifiedKey), fileName),
      () => ({}),
      isKvRecord
    )
  }

  get(key: string): PluginJsonValue | undefined {
    return this.file.read()?.held[key]
  }

  getAll(): Record<string, PluginJsonValue> {
    return this.file.read()?.held ?? {}
  }

  /** As `getAll`, but a file that can't be read throws instead of reading as empty. */
  getAllOrThrow(): Record<string, PluginJsonValue> {
    const stored = this.file.read()
    if (!stored) {
      throw new Error('storage file exists but could not be read')
    }
    return stored.held
  }

  keys(): string[] {
    return Object.keys(this.getAll())
  }

  set(key: string, value: PluginJsonValue): PluginKvWriteResult {
    let serialized: string
    try {
      serialized = JSON.stringify(value)
    } catch {
      return { ok: false, error: 'value is not JSON-serializable' }
    }
    if (serialized === undefined) {
      return { ok: false, error: 'value is not JSON-serializable' }
    }
    if (Buffer.byteLength(serialized, 'utf8') > PLUGIN_STORAGE_VALUE_MAX_BYTES) {
      return { ok: false, error: `value exceeds ${PLUGIN_STORAGE_VALUE_MAX_BYTES} bytes` }
    }
    const stored = this.file.read()
    if (!stored) {
      return { ok: false, error: UNREADABLE_STORE_ERROR }
    }
    const settings = stored.held
    if (!Object.hasOwn(settings, key) && Object.keys(settings).length >= PLUGIN_STORAGE_KEY_LIMIT) {
      return { ok: false, error: `storage exceeds the ${PLUGIN_STORAGE_KEY_LIMIT}-key limit` }
    }
    settings[key] = value
    const nextFile = JSON.stringify(settings, null, 2)
    if (Buffer.byteLength(nextFile, 'utf8') > PLUGIN_STORAGE_TOTAL_MAX_BYTES) {
      return { ok: false, error: `storage exceeds ${PLUGIN_STORAGE_TOTAL_MAX_BYTES} bytes` }
    }
    if (!this.file.write(nextFile, stored.corrupt)) {
      return { ok: false, error: UNREADABLE_STORE_ERROR }
    }
    return { ok: true }
  }

  delete(key: string): PluginKvWriteResult {
    return this.deleteWhere((stored) => stored === key)
      ? { ok: true }
      : { ok: false, error: UNREADABLE_STORE_ERROR }
  }

  /** Throws when nobody can tell what is stored: the caller promises that nothing is left. */
  deleteWithPrefix(prefix: string): void {
    if (!this.deleteWhere((stored) => stored.startsWith(prefix))) {
      throw new Error(UNREADABLE_STORE_ERROR)
    }
  }

  private deleteWhere(matches: (key: string) => boolean): boolean {
    const settings = this.file.read()?.held
    if (!settings) {
      // Rewriting what we could not read would drop every other key in the store.
      return false
    }
    const deleted = Object.keys(settings).filter(matches)
    if (deleted.length > 0) {
      deleted.forEach((key) => delete settings[key])
      this.file.write(JSON.stringify(settings, null, 2), false)
    }
    return true
  }
}
