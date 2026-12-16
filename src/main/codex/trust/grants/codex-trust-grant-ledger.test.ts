import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import type * as NodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  readCodexTrustGrantLedgerHome,
  writeCodexTrustGrantLedgerHome
} from './codex-trust-grant-ledger'

const failure = vi.hoisted(() => ({ armWrite: false }))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  const writeFileSync: typeof actual.writeFileSync = (path, data, options) => {
    if (failure.armWrite) {
      actual.writeFileSync(path, 'partial')
      throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })
    }
    actual.writeFileSync(path, data, options)
  }
  return { ...actual, writeFileSync }
})

describe('codex trust grant ledger', () => {
  let dir: string
  const ledgerPath = (): string => join(dir, 'trust-grant-ledger.json')

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-trust-grant-ledger-'))
  })

  afterEach(() => {
    failure.armWrite = false
    rmSync(dir, { recursive: true, force: true })
  })

  it('keeps the previous grants and no temp file when a write runs out of space', () => {
    writeCodexTrustGrantLedgerHome('home-a', { binary: null, entries: {} }, ledgerPath())
    const before = readFileSync(ledgerPath(), 'utf8')

    failure.armWrite = true
    expect(() =>
      writeCodexTrustGrantLedgerHome('home-b', { binary: null, entries: {} }, ledgerPath())
    ).toThrow('no space left on device')

    expect(readFileSync(ledgerPath(), 'utf8')).toBe(before)
    expect(readCodexTrustGrantLedgerHome('home-a', ledgerPath())).not.toBeNull()
    expect(readdirSync(dir)).toEqual(['trust-grant-ledger.json'])
  })
})
