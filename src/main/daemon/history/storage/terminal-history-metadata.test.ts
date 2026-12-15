import { mkdtempSync, promises as fsPromises, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  newTerminalHistoryMeta,
  stampTerminalHistoryResizeModelAsync,
  updateTerminalHistoryMeta,
  updateTerminalHistoryProbedCwd,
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

describe('terminal-history-metadata concurrent writes', () => {
  it('preserves resize, reopen, cwd and exit metadata across overlapping updates', async () => {
    const dir = createTempDir()
    const metaPath = join(dir, 'meta.json')
    await writeTerminalHistoryMeta(dir, {
      ...newTerminalHistoryMeta({ cwd: '/tmp/work', cols: 120, rows: 40 }, 'conpty-viewport-v1'),
      endedAt: '2026-12-01T00:00:00.000Z',
      exitCode: 0
    })
    await Promise.all([
      stampTerminalHistoryResizeModelAsync(dir, null),
      updateTerminalHistoryMeta(dir, { endedAt: null, exitCode: null }),
      updateTerminalHistoryProbedCwd(dir, '/tmp/probed')
    ])
    const reopened = JSON.parse(readFileSync(metaPath, 'utf-8'))
    expect(reopened).toMatchObject({ endedAt: null, exitCode: null, lastProbedCwd: '/tmp/probed' })
    expect('resizeModel' in reopened).toBe(false)

    const endedAt = '2026-12-01T00:01:00.000Z'
    await Promise.all([
      updateTerminalHistoryMeta(dir, { endedAt, exitCode: 7 }),
      updateTerminalHistoryProbedCwd(dir, '/tmp/late')
    ])
    expect(JSON.parse(readFileSync(metaPath, 'utf-8'))).toMatchObject({
      endedAt,
      exitCode: 7,
      lastProbedCwd: '/tmp/probed'
    })
    expect(readdirSync(dir)).toEqual(['meta.json'])
  })

  it('bounds interrupted writes to a single meta.json.tmp file and replaces it on the next write', async () => {
    const dir = createTempDir()
    const metaPath = join(dir, 'meta.json')
    await writeTerminalHistoryMeta(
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
