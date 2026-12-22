import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { KeyedJsonRowCache } from '../../sqlite/row-cache/keyed-json-row-cache'
import { assemble, LAST_STATUS_SCHEMA_VERSION, parseRowKey, rowKey } from './last-status-saved-rows'

const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('last-status saved row keys', () => {
  it('keeps the complete pane key through a SQLite round trip', () => {
    const directory = mkdtempSync(join(tmpdir(), 'orca-last-status-rows-'))
    directories.push(directory)
    const path = join(directory, 'last-status.db')
    const paneKey = 'pane:terminal:11111111-1111-4111-8111-111111111111'
    const key = rowKey('entry', paneKey)

    const writer = new KeyedJsonRowCache(path, {
      schemaVersion: LAST_STATUS_SCHEMA_VERSION,
      holdConnection: false
    })
    writer.write([{ key, json: JSON.stringify({ paneKey, state: 'working' }) }])

    const reader = new KeyedJsonRowCache(path, {
      schemaVersion: LAST_STATUS_SCHEMA_VERSION,
      holdConnection: false
    })
    const loaded = reader.load(() => null)
    expect(loaded.kind).toBe('rows')
    if (loaded.kind !== 'rows') {
      return
    }

    expect(loaded.rows).toHaveLength(1)
    expect(loaded.rows[0]?.key).toBe(key)
    expect(assemble(loaded.rows).entries[paneKey]).toEqual({ paneKey, state: 'working' })
  })

  it('continues to parse rows written with the legacy separator', () => {
    expect(parseRowKey('entry\u0000pane-key')).toEqual({ kind: 'entry', key: 'pane-key' })
    expect(parseRowKey('exit\u0000')).toEqual({ kind: 'exit', key: '' })
    expect(parseRowKey('entry\u0000pane\u0001with-new-separator')).toEqual({
      kind: 'entry',
      key: 'pane\u0001with-new-separator'
    })
  })
})
