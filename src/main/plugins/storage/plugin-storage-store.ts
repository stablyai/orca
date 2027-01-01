import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { isQualifiedPluginKey } from '#shared/plugins/frames/plugin-tab-key'
import {
  PLUGIN_STORAGE_KEY_LIMIT,
  PLUGIN_STORAGE_TOTAL_MAX_BYTES,
  PLUGIN_STORAGE_VALUE_MAX_BYTES,
  type PluginJsonValue
} from '#shared/plugins/workers/plugin-host-api-storage-schemas'
import { writeSecureFile } from '#shared/secure-storage/secure-file'
import { isPlainRecord } from '#shared/validation/plain-record'

// Keep plugin data/settings in separate qualified-key files (adapted from community PR #5801).

export const UNREADABLE_STORE_ERROR =
  'storage file exists but could not be read; refusing to overwrite it'

export function pluginDataDir(pluginsDataDir: string, qualifiedKey: string): string {
  if (!isQualifiedPluginKey(qualifiedKey)) {
    throw new Error(`unsafe plugin key: ${qualifiedKey}`)
  }
  return join(pluginsDataDir, qualifiedKey)
}

/** One JSON file of a plugin's data. An existing unreadable file is never an empty store. */
export class PluginStoreFile<T> {
  constructor(
    private readonly filePath: string,
    private readonly empty: () => T,
    private readonly isValid: (parsed: unknown) => parsed is T
  ) {}

  read(): T | null {
    try {
      const stat = statSync(this.filePath, { throwIfNoEntry: false })
      if (!stat) {
        return this.empty()
      }
      if (!stat.isFile() || stat.size === 0 || stat.size > PLUGIN_STORAGE_TOTAL_MAX_BYTES) {
        return null
      }
      const parsed: unknown = JSON.parse(readFileSync(this.filePath, 'utf8'))
      return this.isValid(parsed) ? parsed : null
    } catch {
      return null
    }
  }

  write(contents: string): void {
    writeSecureFile(this.filePath, contents)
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

  private requireReadable(): Record<string, PluginJsonValue> {
    const entries = this.file.read()
    if (!entries) {
      throw new Error(UNREADABLE_STORE_ERROR)
    }
    return entries
  }

  get(key: string): PluginJsonValue | undefined {
    const entries = this.requireReadable()
    return Object.hasOwn(entries, key) ? entries[key] : undefined
  }

  getAll(): Record<string, PluginJsonValue> {
    // Settings and panels can display defaults without enabling writes to an unreadable file.
    return this.file.read() ?? {}
  }

  keys(): string[] {
    return Object.keys(this.requireReadable())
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
    const settings = this.file.read()
    if (!settings) {
      return { ok: false, error: UNREADABLE_STORE_ERROR }
    }
    if (!Object.hasOwn(settings, key) && Object.keys(settings).length >= PLUGIN_STORAGE_KEY_LIMIT) {
      return { ok: false, error: `storage exceeds the ${PLUGIN_STORAGE_KEY_LIMIT}-key limit` }
    }
    settings[key] = value
    const nextFile = JSON.stringify(settings, null, 2)
    if (Buffer.byteLength(nextFile, 'utf8') > PLUGIN_STORAGE_TOTAL_MAX_BYTES) {
      return { ok: false, error: `storage exceeds ${PLUGIN_STORAGE_TOTAL_MAX_BYTES} bytes` }
    }
    this.file.write(nextFile)
    return { ok: true }
  }

  delete(key: string): void {
    const settings = this.requireReadable()
    if (Object.hasOwn(settings, key)) {
      delete settings[key]
      this.file.write(JSON.stringify(settings, null, 2))
    }
  }

  /** Throws when the store is unreadable: the caller promises that nothing is left. */
  deleteWithPrefix(prefix: string): void {
    const settings = this.requireReadable()
    let changed = false
    for (const key in settings) {
      if (Object.hasOwn(settings, key) && key.startsWith(prefix)) {
        delete settings[key]
        changed = true
      }
    }
    if (changed) {
      this.file.write(JSON.stringify(settings, null, 2))
    }
  }
}
