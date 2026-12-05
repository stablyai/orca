import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PACK_INDEX_PROBE_TIMEOUT_MS, probeRepoPackIndexDirectory } from './repo-pack-index-state'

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

    expect(result.timedOut).toBe(true)
    expect(result.protected).toBe(false)
  })

  it('still protects directories containing a multi-pack-index bitmap', async () => {
    const dir = makePackDir()
    writeFileSync(join(dir, 'multi-pack-index-abc.bitmap'), '')
    writeFileSync(join(dir, 'pack-a.pack'), '')

    const result = await probeRepoPackIndexDirectory(dir, 64, new AbortController().signal)

    expect(result.protected).toBe(true)
    expect(result.timedOut).toBe(false)
  })
})
