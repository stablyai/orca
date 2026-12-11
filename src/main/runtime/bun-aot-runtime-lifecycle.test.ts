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

  it('prunes stale versions and keeps active, newest staged, and live terminal/relay daemon pinned versions', async () => {
    const userDataPath = await mkdtemp(join(tmpdir(), 'bun-aot-prune-'))
    dirs.push(userDataPath)
    const root = join(userDataPath, 'runtime', 'bun-aot')
    const daemonDir = join(userDataPath, 'daemon')
    const relayDir = join(daemonDir, 'relay')
    const oldDeadDir = join(root, '1.4.300')
    const oldTerminalPinnedDir = join(root, '1.4.302')
    const oldRelayPinnedDir = join(root, '1.4.303')
    const activeDir = join(root, '1.4.305')
    const olderStagedDir = join(root, '1.4.306')
    const newestStagedDir = join(root, '1.4.307')
    for (const dir of [
      oldDeadDir,
      oldTerminalPinnedDir,
      oldRelayPinnedDir,
      activeDir,
      olderStagedDir,
      newestStagedDir,
      relayDir
    ]) {
      await mkdir(dir, { recursive: true })
    }
    await writeFile(join(oldDeadDir, 'orca-runtime'), 'old-dead')
    await writeFile(join(oldTerminalPinnedDir, 'orca-runtime'), 'old-terminal-pinned')
    await writeFile(join(oldRelayPinnedDir, 'orca-runtime'), 'old-relay-pinned')
    await writeFile(join(activeDir, 'orca-runtime'), 'active')
    await writeFile(join(activeDir, 'orca-runtime.download.tmp'), 'partial')
    await writeFile(join(olderStagedDir, 'orca-runtime'), 'older-staged')
    await writeFile(join(newestStagedDir, 'orca-runtime'), 'newest-staged')
    await writeFile(
      join(daemonDir, 'daemon-v74.pid'),
      JSON.stringify({ pid: 424242, appVersion: '1.4.302' })
    )
    await writeFile(
      join(relayDir, 'daemon-v74.pid'),
      JSON.stringify({ pid: 434343, appVersion: '1.4.303' })
    )

    await pruneBunAotRuntimes({
      userDataPath,
      keepVersions: new Set(['1.4.305']),
      keepNewerThanVersion: '1.4.305',
      pruneTempFiles: true,
      isPidAlive: (pid) => pid === 424242 || pid === 434343
    })

    expect(await exists(oldDeadDir)).toBe(false)
    expect(await exists(join(oldTerminalPinnedDir, 'orca-runtime'))).toBe(true)
    expect(await exists(join(oldRelayPinnedDir, 'orca-runtime'))).toBe(true)
    expect(await exists(join(activeDir, 'orca-runtime'))).toBe(true)
    expect(await exists(join(activeDir, 'orca-runtime.download.tmp'))).toBe(false)
    expect(await exists(olderStagedDir)).toBe(false)
    expect(await exists(join(newestStagedDir, 'orca-runtime'))).toBe(true)

    // Opting out preserves live daemon/relay pinned versions, then reclaims root once both exit.
    await pruneBunAotRuntimes({
      userDataPath,
      keepVersions: new Set(),
      isPidAlive: (pid) => pid === 434343
    })
    expect(await exists(oldTerminalPinnedDir)).toBe(false)
    expect(await exists(join(oldRelayPinnedDir, 'orca-runtime'))).toBe(true)
    expect(await exists(activeDir)).toBe(false)

    await pruneBunAotRuntimes({
      userDataPath,
      keepVersions: new Set(),
      isPidAlive: () => false
    })
    expect(await exists(root)).toBe(false)
  })
})
