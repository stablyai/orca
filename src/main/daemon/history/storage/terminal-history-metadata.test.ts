import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  newTerminalHistoryMeta,
  stampTerminalHistoryResizeModelAsync,
  updateTerminalHistoryMeta,
  writeTerminalHistoryMeta
} from './terminal-history-metadata'

const tempDirs: string[] = []

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-history-meta-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  vi.restoreAllMocks()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('terminal-history-metadata concurrent sync and async writes', () => {
  it('never corrupts meta.json or loses reopen fields when async resize-model stamping overlaps sync updates', async () => {
    const dir = createTempDir()
    const metaPath = join(dir, 'meta.json')

    for (let i = 0; i < 400; i++) {
      writeTerminalHistoryMeta(dir, {
        ...newTerminalHistoryMeta({ cwd: '/tmp/work', cols: 120, rows: 40 }, 'conpty-viewport-v1'),
        endedAt: '2026-12-01T00:00:00.000Z',
        exitCode: 0
      })

      const stampPromise = stampTerminalHistoryResizeModelAsync(dir, null)
      if (i % 2 === 0) {
        await Promise.resolve()
      }
      updateTerminalHistoryMeta(dir, { endedAt: null, exitCode: null })
      await stampPromise

      const parsed = JSON.parse(readFileSync(metaPath, 'utf-8'))
      expect(parsed).toMatchObject({ endedAt: null, exitCode: null })
      expect('resizeModel' in parsed).toBe(false)
    }

    expect(readdirSync(dir)).toEqual(['meta.json'])
  })
})
