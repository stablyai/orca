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

  it('prunes stale versions and .download.tmp while keeping active, newer staged, and live-daemon pinned versions', async () => {
    const userDataPath = await mkdtemp(join(tmpdir(), 'bun-aot-prune-'))
    dirs.push(userDataPath)
    const root = join(userDataPath, 'runtime', 'bun-aot')
    const daemonDir = join(userDataPath, 'daemon')
    const oldDeadDir = join(root, '1.4.300')
    const oldPinnedDir = join(root, '1.4.302')
    const activeDir = join(root, '1.4.305')
    const stagedDir = join(root, '1.4.306')
    await mkdir(oldDeadDir, { recursive: true })
    await mkdir(oldPinnedDir, { recursive: true })
    await mkdir(activeDir, { recursive: true })
    await mkdir(stagedDir, { recursive: true })
    await mkdir(daemonDir, { recursive: true })
    await writeFile(join(oldDeadDir, 'orca-runtime'), 'old-dead')
    await writeFile(join(oldPinnedDir, 'orca-runtime'), 'old-pinned')
    await writeFile(join(activeDir, 'orca-runtime'), 'active')
    await writeFile(join(activeDir, 'orca-runtime.download.tmp'), 'partial')
    await writeFile(join(stagedDir, 'orca-runtime'), 'staged')
    await writeFile(
      join(daemonDir, 'daemon-v74.pid'),
      JSON.stringify({
        pid: 424242,
        appVersion: '1.4.302',
        spawnerExecPath: join(oldPinnedDir, 'orca-runtime')
      })
    )

    await pruneBunAotRuntimes({
      userDataPath,
      keepVersions: new Set(['1.4.305']),
      keepNewerThanVersion: '1.4.305',
      pruneTempFiles: true,
      isPidAlive: (pid) => pid === 424242
    })

    expect(await exists(oldDeadDir)).toBe(false)
    expect(await exists(join(oldPinnedDir, 'orca-runtime'))).toBe(true)
    expect(await exists(join(activeDir, 'orca-runtime'))).toBe(true)
    expect(await exists(join(activeDir, 'orca-runtime.download.tmp'))).toBe(false)
    expect(await exists(join(stagedDir, 'orca-runtime'))).toBe(true)

    // Opting out still preserves live-daemon pinned version, then reclaims root once daemon exits.
    await pruneBunAotRuntimes({
      userDataPath,
      keepVersions: new Set(),
      isPidAlive: (pid) => pid === 424242
    })
    expect(await exists(join(oldPinnedDir, 'orca-runtime'))).toBe(true)
    expect(await exists(activeDir)).toBe(false)

    await pruneBunAotRuntimes({
      userDataPath,
      keepVersions: new Set(),
      isPidAlive: () => false
    })
    expect(await exists(root)).toBe(false)
  })
})
