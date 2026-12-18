import { describe, expect, it } from 'vitest'
import { buildActiveOpenRowKeys } from './active-open-file-keys'

describe('active row for a decomposed (NFD) open file', () => {
  it('selects the composed (NFC) Git row on a host that reads both as one file', () => {
    const rowKey = `unstaged::${'café.txt'.normalize('NFC')}`
    const signature = `edit::${'café.txt'.normalize('NFD')}`

    expect([...buildActiveOpenRowKeys(signature, new Set([rowKey]), () => true)]).toEqual([rowKey])
  })
})
