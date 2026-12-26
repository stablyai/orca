import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { probeRepoPackIndexDirectory } from './repo-pack-index-state'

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

  it('still protects directories containing a multi-pack-index bitmap', async () => {
    const dir = makePackDir()
    writeFileSync(join(dir, 'multi-pack-index-abc.bitmap'), '')
    writeFileSync(join(dir, 'pack-a.pack'), '')

    const result = await probeRepoPackIndexDirectory(dir, 64, new AbortController().signal)

    expect(result.protected).toBe(true)
    expect(result.timedOut).toBe(false)
  })

  it('excludes orphan, .keep, .mtimes cruft, and .tmp packs from eligiblePackCountFloor and detects multi-pack-index + bitmaps', async () => {
    const dir = makePackDir()
    writeFileSync(join(dir, 'pack-eligible.pack'), '')
    writeFileSync(join(dir, 'pack-eligible.idx'), '')
    writeFileSync(join(dir, 'pack-orphan.pack'), '')
    writeFileSync(join(dir, 'pack-kept.pack'), '')
    writeFileSync(join(dir, 'pack-kept.idx'), '')
    writeFileSync(join(dir, 'pack-kept.keep'), '')
    writeFileSync(join(dir, 'pack-cruft.pack'), '')
    writeFileSync(join(dir, 'pack-cruft.idx'), '')
    writeFileSync(join(dir, 'pack-cruft.mtimes'), '')
    writeFileSync(join(dir, '.tmp-123-pack.pack'), '')
    writeFileSync(join(dir, 'pack-eligible.bitmap'), '')
    writeFileSync(join(dir, 'multi-pack-index'), Buffer.alloc(4))

    const result = await probeRepoPackIndexDirectory(dir, 128, new AbortController().signal)

    expect(result).toEqual({
      packCountFloor: 5,
      eligiblePackCountFloor: 1,
      eligiblePackCountExact: 1,
      hasPromisorPacks: false,
      hasPackBitmap: true,
      hasMultiPackIndex: true,
      protected: true,
      timedOut: false
    })
  })
})
