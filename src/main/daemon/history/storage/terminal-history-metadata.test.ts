import {
  mkdtempSync,
  promises as fsPromises,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  newTerminalHistoryMeta,
  readTerminalHistoryMeta,
  stampTerminalHistoryResizeModelAsync,
  updateTerminalHistoryMeta,
  updateTerminalHistoryProbedCwd,
  writeTerminalHistoryMeta
} from './terminal-history-metadata'

vi.mock(import('node:fs'), async (importOriginal) => {
  const fs = await importOriginal()
  return { ...fs, writeFileSync: vi.fn(fs.writeFileSync) }
})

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
  it('preserves the previous session when a sync update writes only part of its JSON', () => {
    const dir = createTempDir()
    const meta = newTerminalHistoryMeta({ cwd: '/tmp/work', cols: 120, rows: 40 }, null)
    writeTerminalHistoryMeta(dir, meta)

    vi.mocked(writeFileSync).mockImplementationOnce((path, _data, options) => {
      writeFileSync(path, '{"cwd":', options)
      throw new Error('disk full')
    })

    expect(() => updateTerminalHistoryMeta(dir, { cols: 80 })).toThrow('disk full')
    expect(readTerminalHistoryMeta(dirname(dir), basename(dir))).toEqual({
      status: 'readable',
      meta
    })
    expect(readdirSync(dir)).toEqual(['meta.json'])
  })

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

  it('keeps meta.json valid and preserves sync close fields when probed cwd update overlaps sync close', async () => {
    const dir = createTempDir()
    const metaPath = join(dir, 'meta.json')

    for (let i = 0; i < 200; i++) {
      writeTerminalHistoryMeta(
        dir,
        newTerminalHistoryMeta({ cwd: '/tmp/initial', cols: 100, rows: 30 }, null)
      )

      const cwdPromise = updateTerminalHistoryProbedCwd(dir, `/tmp/probed-${i}`)
      if (i % 2 === 0) {
        await Promise.resolve()
      }
      const endedAt = `2026-12-01T00:00:${String(i % 60).padStart(2, '0')}.000Z`
      updateTerminalHistoryMeta(dir, { endedAt, exitCode: 0 })
      await cwdPromise

      const parsed = JSON.parse(readFileSync(metaPath, 'utf-8'))
      expect(parsed).toMatchObject({ endedAt, exitCode: 0 })
    }

    expect(readdirSync(dir)).toEqual(['meta.json'])
  })

  it('bounds interrupted writes to a single meta.json.tmp file and replaces it on the next write', async () => {
    const dir = createTempDir()
    const metaPath = join(dir, 'meta.json')
    writeTerminalHistoryMeta(
      dir,
      newTerminalHistoryMeta({ cwd: '/tmp/initial', cols: 100, rows: 30 }, null)
    )

    const realWriteFile = fsPromises.writeFile.bind(fsPromises)
    const writeSpy = vi
      .spyOn(fsPromises, 'writeFile')
      .mockImplementation(async (path, data, opts) => {
        await realWriteFile(path, data, opts)
        throw new Error('simulated process kill before rename')
      })
    const rmSpy = vi.spyOn(fsPromises, 'rm').mockRejectedValue(new Error('skipped on kill'))

    for (let i = 1; i <= 3; i++) {
      await expect(updateTerminalHistoryProbedCwd(dir, `/tmp/interrupted-${i}`)).rejects.toThrow(
        'simulated process kill before rename'
      )
    }

    expect(readdirSync(dir).sort()).toEqual(['meta.json', 'meta.json.tmp'])

    writeSpy.mockRestore()
    rmSpy.mockRestore()

    await updateTerminalHistoryProbedCwd(dir, '/tmp/recovered')
    expect(readdirSync(dir)).toEqual(['meta.json'])
    expect(JSON.parse(readFileSync(metaPath, 'utf-8'))).toMatchObject({
      cwd: '/tmp/initial',
      lastProbedCwd: '/tmp/recovered'
    })
  })
})
