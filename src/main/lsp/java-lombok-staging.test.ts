import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { stageVerifiedLombokJar } from './java-lombok-staging'

const sha256Of = (content: string): string => createHash('sha256').update(content).digest('hex')

describe('stageVerifiedLombokJar', () => {
  let dir: string
  let stagingDir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-lombok-staging-'))
    stagingDir = join(dir, 'staged')
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('loads a private copy whose bytes matched the allowlist, not the cache file', async () => {
    const source = join(dir, 'lombok-1.18.48.jar')
    writeFileSync(source, 'official-bytes')

    const staged = await stageVerifiedLombokJar(source, sha256Of('official-bytes'), stagingDir)
    writeFileSync(source, 'swapped-after-verification')

    expect(staged).toBe(join(stagingDir, `lombok-${sha256Of('official-bytes')}.jar`))
    expect(readFileSync(staged!, 'utf-8')).toBe('official-bytes')
    if (process.platform !== 'win32') {
      expect(statSync(stagingDir).mode & 0o077).toBe(0)
      expect(statSync(staged!).mode & 0o077).toBe(0)
    }
  })

  it('rejects a cache file whose bytes changed before they were copied', async () => {
    const source = join(dir, 'lombok-1.18.48.jar')
    writeFileSync(source, 'swapped-before-copy')

    await expect(
      stageVerifiedLombokJar(source, sha256Of('official-bytes'), stagingDir)
    ).resolves.toBeNull()
    expect(readdirSync(stagingDir)).toEqual([])
  })
})
