import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { pruneBunAotRuntimes } from './bun-aot-runtime-lifecycle'

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

describe('pruneBunAotRuntimes', () => {
  const dirs: string[] = []

  afterEach(async () => {
    while (dirs.length > 0) {
      const dir = dirs.pop()
      if (dir) {
        await rm(dir, { recursive: true, force: true })
      }
    }
  })

  it('prunes stale versions and .download.tmp files while keeping active and staged versions', async () => {
    const userDataPath = await mkdtemp(join(tmpdir(), 'bun-aot-prune-'))
    dirs.push(userDataPath)
    const root = join(userDataPath, 'runtime', 'bun-aot')
    const oldDir = join(root, '1.4.300')
    const activeDir = join(root, '1.4.305')
    const stagedDir = join(root, '1.4.306')
    await mkdir(oldDir, { recursive: true })
    await mkdir(activeDir, { recursive: true })
    await mkdir(stagedDir, { recursive: true })
    await writeFile(join(oldDir, 'orca-runtime'), 'old')
    await writeFile(join(activeDir, 'orca-runtime'), 'active')
    await writeFile(join(activeDir, 'orca-runtime.download.tmp'), 'partial')
    await writeFile(join(stagedDir, 'orca-runtime'), 'staged')

    await pruneBunAotRuntimes({
      userDataPath,
      keepVersions: new Set(['1.4.305', '1.4.306']),
      pruneTempFiles: true
    })

    expect(await exists(oldDir)).toBe(false)
    expect(await exists(join(activeDir, 'orca-runtime'))).toBe(true)
    expect(await exists(join(activeDir, 'orca-runtime.download.tmp'))).toBe(false)
    expect(await exists(join(stagedDir, 'orca-runtime'))).toBe(true)

    // Opting out (empty keep set) reclaims the entire runtime/bun-aot directory.
    await pruneBunAotRuntimes({ userDataPath, keepVersions: new Set() })
    expect(await exists(root)).toBe(false)
  })
})
