import { type Dirent, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as openDirectoryModule from '../../../../shared/open-directory'
import { PACK_INDEX_PROBE_TIMEOUT_MS, probeRepoPackIndexDirectory } from './repo-pack-index-state'

vi.mock('../../../../shared/open-directory', { spy: true })

describe('probeRepoPackIndexDirectory', () => {
  const dirs: string[] = []

  const makePackDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-pack-index-state-'))
    dirs.push(dir)
    return dir
  }

  afterEach(() => {
    vi.restoreAllMocks()
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reports wall-clock timeout as timedOut rather than protected', async () => {
    const dir = makePackDir()
    writeFileSync(join(dir, 'pack-a.pack'), '')
    writeFileSync(join(dir, 'pack-b.pack'), '')

    let clock = 1_000
    vi.spyOn(Date, 'now').mockImplementation(() => {
      const current = clock
      clock += PACK_INDEX_PROBE_TIMEOUT_MS
      return current
    })

    const result = await probeRepoPackIndexDirectory(dir, 64, new AbortController().signal)

    expect(result).toEqual({ packCountFloor: 0, protected: false, timedOut: true })
  })

  it('still protects directories containing a multi-pack-index bitmap', async () => {
    const dir = makePackDir()
    writeFileSync(join(dir, 'multi-pack-index-abc.bitmap'), '')
    writeFileSync(join(dir, 'pack-a.pack'), '')

    const result = await probeRepoPackIndexDirectory(dir, 64, new AbortController().signal)

    expect(result.protected).toBe(true)
    expect(result.timedOut).toBe(false)
  })

  it('does not falsely protect large partial-clone pack directories past 65,536 entries', async () => {
    const dir = makePackDir()
    const makeFileDirent = (name: string): Dirent => ({
      name,
      parentPath: dir,
      isFile: () => true,
      isDirectory: () => false,
      isBlockDevice: () => false,
      isCharacterDevice: () => false,
      isSymbolicLink: () => false,
      isFIFO: () => false,
      isSocket: () => false
    })
    const packEntry = makeFileDirent('pack-0000.pack')
    const sidecarEntry = makeFileDirent('pack-0000.promisor')
    let index = 0
    const next = (): Dirent | null => {
      if (index >= 72_000) {
        return null
      }
      const entry = index % 4 === 0 ? packEntry : sidecarEntry
      index += 1
      return entry
    }
    vi.spyOn(openDirectoryModule, 'openDirectory').mockResolvedValueOnce({
      path: dir,
      read: async () => next(),
      readSync: () => next(),
      close: async () => {},
      closeSync: () => {},
      async *[Symbol.asyncIterator]() {
        for (let entry = next(); entry; entry = next()) {
          yield entry
        }
      }
    })

    const result = await probeRepoPackIndexDirectory(dir, 64, new AbortController().signal)

    expect(result).toEqual({ packCountFloor: 64, protected: false, timedOut: false })
  })
})
