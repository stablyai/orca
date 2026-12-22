import { describe, expect, it } from 'vitest'
import {
  SOURCE_CONTROL_FILE_FILTER_STORAGE_KEY,
  createDefaultPersistedSourceControlFileFilter,
  normalizePersistedSourceControlFileFilter,
  readPersistedSourceControlFileFilter,
  writePersistedSourceControlFileFilter
} from './source-control-file-filter-persistence'

function createMemoryStorage() {
  const map = new Map<string, string>()
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value)
    },
    raw: map
  }
}

describe('source-control-file-filter-persistence', () => {
  it('round-trips exclude rules and enabled flag through storage', () => {
    const storage = createMemoryStorage()
    const rules = '**/generated/**,**test.go,mock**,**/mock/**'

    expect(
      writePersistedSourceControlFileFilter(
        { excludePattern: rules, excludeEnabled: true },
        storage
      )
    ).toBe(true)
    expect(readPersistedSourceControlFileFilter(storage)).toEqual({
      excludePattern: rules,
      excludeEnabled: true
    })

    writePersistedSourceControlFileFilter({ excludePattern: rules, excludeEnabled: false }, storage)
    expect(readPersistedSourceControlFileFilter(storage)).toEqual({
      excludePattern: rules,
      excludeEnabled: false
    })
  })

  it('falls back to defaults on missing, malformed, or corrupted storage values', () => {
    const storage = createMemoryStorage()
    expect(readPersistedSourceControlFileFilter(storage)).toEqual(
      createDefaultPersistedSourceControlFileFilter()
    )

    storage.raw.set(SOURCE_CONTROL_FILE_FILTER_STORAGE_KEY, '{bad json')
    expect(readPersistedSourceControlFileFilter(storage)).toEqual(
      createDefaultPersistedSourceControlFileFilter()
    )

    expect(
      normalizePersistedSourceControlFileFilter({ excludePattern: 123, excludeEnabled: 'yes' })
    ).toEqual({
      excludePattern: '',
      excludeEnabled: true
    })
  })

  it('handles unavailable or throwing storage safely without crashing', () => {
    const throwingStorage = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('quota exceeded')
      }
    }
    expect(readPersistedSourceControlFileFilter(throwingStorage)).toEqual(
      createDefaultPersistedSourceControlFileFilter()
    )
    expect(
      writePersistedSourceControlFileFilter(
        { excludePattern: '**/mock/**', excludeEnabled: true },
        throwingStorage
      )
    ).toBe(false)
    expect(readPersistedSourceControlFileFilter(null)).toEqual(
      createDefaultPersistedSourceControlFileFilter()
    )
    expect(
      writePersistedSourceControlFileFilter(
        { excludePattern: '**/mock/**', excludeEnabled: true },
        null
      )
    ).toBe(false)
  })
})
