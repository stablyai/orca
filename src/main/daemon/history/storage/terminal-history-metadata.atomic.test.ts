import { promises as fsPromises, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { newTerminalHistoryMeta, writeTerminalHistoryMeta } from './terminal-history-metadata'

describe('terminal history meta atomic write', () => {
  let dir: string
  const metaPath = (): string => join(dir, 'meta.json')

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-history-meta-atomic-'))
  })

  afterEach(() => {
    vi.restoreAllMocks()
    rmSync(dir, { recursive: true, force: true })
  })

  it('keeps the previous meta and no temp file when a write runs out of space', async () => {
    await writeTerminalHistoryMeta(dir, {
      ...newTerminalHistoryMeta({ cwd: '/tmp/work', cols: 120, rows: 40 }, null),
      endedAt: '2026-12-01T00:00:00.000Z',
      exitCode: 0
    })
    const before = readFileSync(metaPath(), 'utf-8')

    const writeFile = fsPromises.writeFile.bind(fsPromises)
    vi.spyOn(fsPromises, 'writeFile').mockImplementationOnce(async (path, _data, options) => {
      await writeFile(path, '{"cwd":"/tmp/work"', options)
      throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })
    })
    await expect(
      writeTerminalHistoryMeta(
        dir,
        newTerminalHistoryMeta({ cwd: '/tmp/other', cols: 80, rows: 24 }, null)
      )
    ).rejects.toThrow('no space left on device')

    expect(readFileSync(metaPath(), 'utf-8')).toBe(before)
    expect(readdirSync(dir)).toEqual(['meta.json'])
  })
})
