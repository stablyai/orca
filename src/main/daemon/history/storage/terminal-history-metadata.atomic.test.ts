import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import type * as NodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { newTerminalHistoryMeta, writeTerminalHistoryMeta } from './terminal-history-metadata'

const failure = vi.hoisted(() => ({ armWrite: false }))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  const writeFileSync: typeof actual.writeFileSync = (path, data, options) => {
    if (failure.armWrite) {
      actual.writeFileSync(path, '{"cwd":"/tmp/work"', options)
      throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })
    }
    actual.writeFileSync(path, data, options)
  }
  return { ...actual, writeFileSync }
})

describe('terminal history meta atomic write', () => {
  let dir: string
  const metaPath = (): string => join(dir, 'meta.json')

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-history-meta-atomic-'))
  })

  afterEach(() => {
    failure.armWrite = false
    rmSync(dir, { recursive: true, force: true })
  })

  it('keeps the previous meta and no temp file when a write runs out of space', () => {
    writeTerminalHistoryMeta(dir, {
      ...newTerminalHistoryMeta({ cwd: '/tmp/work', cols: 120, rows: 40 }, null),
      endedAt: '2026-12-01T00:00:00.000Z',
      exitCode: 0
    })
    const before = readFileSync(metaPath(), 'utf-8')

    failure.armWrite = true
    expect(() =>
      writeTerminalHistoryMeta(
        dir,
        newTerminalHistoryMeta({ cwd: '/tmp/other', cols: 80, rows: 24 }, null)
      )
    ).toThrow('no space left on device')

    expect(readFileSync(metaPath(), 'utf-8')).toBe(before)
    expect(readdirSync(dir)).toEqual(['meta.json'])
  })
})
