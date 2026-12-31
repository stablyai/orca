import type * as Fs from 'node:fs'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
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
      if (diskFull.on && typeof data === 'string' && data.includes('/src/new')) {
        actual.writeFileSync(file, data.slice(0, 12), options)
        throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })
      }
      actual.writeFileSync(...args)
    }
  }
})

import {
  markCopiedResource,
  readCopiedResourceSource,
  readFallbackCopyMarker
} from './codex-managed-home-resource-copy-marker'

describe('managed home resource copy marker', () => {
  const dirs: string[] = []

  afterEach(() => {
    diskFull.on = false
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps the previous owner when a save fails partway', async () => {
    const home = mkdtempSync(join(tmpdir(), 'orca-resource-copy-marker-'))
    dirs.push(home)
    markCopiedResource(home, 'skills', '/src/old')
    diskFull.on = true

    expect(() => markCopiedResource(home, 'skills', '/src/new')).toThrow('no space left on device')

    diskFull.on = false
    expect(await readCopiedResourceSource(home, 'skills')).toBe('/src/old')
    const markerDir = join(home, '.orca-resource-copies')
    expect(readdirSync(markerDir)).toEqual(['skills.json'])
    expect(statSync(join(markerDir, 'skills.json')).mode & 0o777).toBe(0o600)
  })

  it('requires AGENTS.override.md fallback copies to be regular files', () => {
    const home = mkdtempSync(join(tmpdir(), 'orca-resource-copy-marker-override-'))
    dirs.push(home)
    const sourcePath = join(home, 'source-override.md')
    const targetPath = join(home, 'AGENTS.override.md')
    writeFileSync(sourcePath, 'global override\n')
    markCopiedResource(home, 'AGENTS.override.md', sourcePath, {
      contents: Buffer.from('global override\n')
    })

    // Regular file matches.
    writeFileSync(targetPath, 'global override\n')
    expect(
      readFallbackCopyMarker(targetPath, home, 'AGENTS.override.md', sourcePath)
    ).not.toBeNull()

    // Directory is rejected.
    rmSync(targetPath)
    mkdirSync(targetPath)
    expect(readFallbackCopyMarker(targetPath, home, 'AGENTS.override.md', sourcePath)).toBeNull()

    // Symlink is rejected (non-Windows).
    if (process.platform !== 'win32') {
      rmSync(targetPath, { recursive: true })
      symlinkSync(sourcePath, targetPath)
      expect(readFallbackCopyMarker(targetPath, home, 'AGENTS.override.md', sourcePath)).toBeNull()
    }
  })
})
