import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import type * as Fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const diskFull = vi.hoisted(() => ({ on: false }))

// A full disk lets part of the bytes land, then fails the write.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof Fs>()
  return {
    ...actual,
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
      const [file, data, options] = args
      if (diskFull.on && typeof data === 'string' && data.includes('"version": 2')) {
        actual.writeFileSync(file, data.slice(0, 8), options)
        throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })
      }
      actual.writeFileSync(...args)
    }
  }
})

import { getProvenancePath, snapshotCodexRuntimeHookTrustProvenance } from './hook-trust-promotion'

describe('Codex hook trust provenance atomic write', () => {
  const homes: string[] = []

  afterEach(() => {
    diskFull.on = false
    for (const home of homes.splice(0)) {
      rmSync(home, { recursive: true, force: true })
    }
  })

  function runtimeHome(): string {
    const home = mkdtempSync(join(tmpdir(), 'orca-codex-provenance-'))
    homes.push(home)
    return home
  }

  it('keeps the previous provenance when a save runs out of space partway', () => {
    const home = runtimeHome()
    const provenancePath = getProvenancePath(home)
    const previous = `${JSON.stringify({ version: 2, entries: {} })}\n`
    writeFileSync(provenancePath, previous)

    diskFull.on = true
    expect(snapshotCodexRuntimeHookTrustProvenance(home)).toBe(false)
    diskFull.on = false

    expect(readFileSync(provenancePath, 'utf-8')).toBe(previous)
    expect(readdirSync(home).filter((name) => name.endsWith('.tmp'))).toEqual([])
    expect(snapshotCodexRuntimeHookTrustProvenance(home)).toBe(true)
  })

  it.skipIf(process.platform === 'win32')('publishes the provenance owner-only', () => {
    const home = runtimeHome()
    expect(snapshotCodexRuntimeHookTrustProvenance(home)).toBe(true)
    expect(statSync(getProvenancePath(home)).mode & 0o777).toBe(0o600)
  })
})
