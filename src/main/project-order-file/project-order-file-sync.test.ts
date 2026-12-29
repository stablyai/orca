import {
  chmod,
  mkdtemp,
  mkdir,
  readFile,
  rm,
  stat,
  symlink,
  unlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getActiveCanonicalProjectOrder } from './active-canonical-project-order'
import { ProjectOrderFileSync } from './project-order-file-sync'

const tempDirs: string[] = []
const activeSyncs: ProjectOrderFileSync[] = []

afterEach(async () => {
  while (activeSyncs.length > 0) {
    activeSyncs.pop()?.dispose()
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

async function createTempHome(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-project-order-'))
  tempDirs.push(dir)
  return dir
}

describe('ProjectOrderFileSync', () => {
  it('is strictly opt-in: never creates ~/.orca/project-order.json when absent and detects later creation', async () => {
    const home = await createTempHome()
    const observed: { status: string; projects: readonly string[] }[] = []

    const sync = new ProjectOrderFileSync({
      homePath: home,
      onOrderChanged: (state) => observed.push({ status: state.status, projects: state.projects }),
      debounceMs: 25
    })
    activeSyncs.push(sync)
    await sync.start()

    expect(await sync.getState()).toMatchObject({ status: 'missing', exists: false, projects: [] })
    const recorded = await sync.recordOrder(['github:org/beta', 'github:org/alpha'])
    expect(recorded).toMatchObject({
      status: 'missing',
      exists: false,
      projects: [],
      written: false
    })
    await expect(readFile(sync.getFilePath(), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })

    // Creating ~/.orca and the file later (even on a headless host) is picked up by the ancestor watcher.
    await mkdir(join(home, '.orca'), { recursive: true })
    await writeFile(
      sync.getFilePath(),
      `${JSON.stringify({ version: 1, projects: ['github:org/beta', 'github:org/alpha'] })}\n`,
      'utf8'
    )
    await vi.waitFor(() => {
      expect(observed.some((entry) => entry.projects.length === 2)).toBe(true)
    })
    expect(getActiveCanonicalProjectOrder()).toEqual(['github:org/beta', 'github:org/alpha'])
  })

  it('merges partial drags without dropping unseen entries, preserves file mode/extra keys, and reports read-only write refusal', async () => {
    const home = await createTempHome()
    await mkdir(join(home, '.orca'), { recursive: true })
    const filePath = join(home, '.orca', 'project-order.json')
    await writeFile(
      filePath,
      `${JSON.stringify(
        {
          version: 1,
          projects: ['github:org/other-pc-only', 'github:org/beta', 'github:org/alpha'],
          customMeta: true
        },
        null,
        2
      )}\n`,
      { encoding: 'utf8', mode: 0o600 }
    )

    const sync = new ProjectOrderFileSync({ homePath: home, debounceMs: 25 })
    activeSyncs.push(sync)
    await sync.start()

    const recorded = await sync.recordOrder(['github:org/alpha', 'github:org/beta'])
    expect(recorded).toMatchObject({
      status: 'ok',
      exists: true,
      written: true,
      projects: ['github:org/other-pc-only', 'github:org/alpha', 'github:org/beta']
    })

    const saved = JSON.parse(await readFile(filePath, 'utf8'))
    expect(saved).toEqual({
      version: 1,
      projects: ['github:org/other-pc-only', 'github:org/alpha', 'github:org/beta'],
      customMeta: true
    })
    if (process.platform !== 'win32') {
      const modeAfter = (await stat(filePath)).mode & 0o777
      expect(modeAfter).toBe(0o600)

      // No-op drag returns written: false without error.
      const noop = await sync.recordOrder(['github:org/alpha', 'github:org/beta'])
      expect(noop).toMatchObject({ status: 'ok', exists: true, written: false })
      expect(noop.writeError).toBeUndefined()

      // Read-only file must not be silently replaced via rename, and caller gets written: false.
      await chmod(filePath, 0o400)
      try {
        const refused = await sync.recordOrder(['github:org/beta', 'github:org/alpha'])
        expect(refused.written).toBe(false)
        expect(refused.projects).toEqual([
          'github:org/other-pc-only',
          'github:org/alpha',
          'github:org/beta'
        ])
        expect(JSON.parse(await readFile(filePath, 'utf8')).projects).toEqual([
          'github:org/other-pc-only',
          'github:org/alpha',
          'github:org/beta'
        ])
      } finally {
        await chmod(filePath, 0o600)
      }
    }

    // Write-hold callback aborts commits without modifying disk.
    const held = await sync.recordOrder(['github:org/beta', 'github:org/alpha'], {
      isWriteHeld: () => true
    })
    expect(held).toMatchObject({ written: false, writeError: 'wsl-move-write-held' })
    expect(JSON.parse(await readFile(filePath, 'utf8')).projects).toEqual([
      'github:org/other-pc-only',
      'github:org/alpha',
      'github:org/beta'
    ])
  })

  it('refuses writes that would exceed entry or byte limits without truncating or corrupting the existing file', async () => {
    const home = await createTempHome()
    await mkdir(join(home, '.orca'), { recursive: true })
    const filePath = join(home, '.orca', 'project-order.json')
    await writeFile(filePath, `${JSON.stringify({ version: 1, projects: [] })}\n`, 'utf8')

    const sync = new ProjectOrderFileSync({ homePath: home, debounceMs: 25 })
    activeSyncs.push(sync)
    await sync.start()

    // Over 10,000 unique entries in a single drag must be refused rather than silently truncated.
    const tooManyKeys = Array.from({ length: 10_001 }, (_, i) => `github:org/repo-${i}`)
    const refusedEntries = await sync.recordOrder(tooManyKeys)
    expect(refusedEntries.written).toBe(false)
    expect(JSON.parse(await readFile(filePath, 'utf8')).projects).toEqual([])

    // Fewer than 10,000 entries but > 1 MiB serialized JSON must hit the byte-limit guard.
    const longPrefix = `github:org/${'a'.repeat(480)}-`
    const byteHeavyKeys = Array.from({ length: 2_300 }, (_, i) => `${longPrefix}${i}`)
    const refusedBytes = await sync.recordOrder(byteHeavyKeys)
    expect(refusedBytes.written).toBe(false)
    expect(refusedBytes.writeError).toContain('bytes')
    expect(JSON.parse(await readFile(filePath, 'utf8')).projects).toEqual([])
  })

  it('watches external edits across symlinks (when supported by platform) and disables sync on deletion', async () => {
    const home = await createTempHome()
    const dotfilesDir = join(home, 'dotfiles')
    await mkdir(join(home, '.orca'), { recursive: true })
    await mkdir(dotfilesDir, { recursive: true })
    const realTarget = join(dotfilesDir, 'project-order.json')
    const filePath = join(home, '.orca', 'project-order.json')
    await writeFile(
      realTarget,
      `${JSON.stringify({ version: 1, projects: ['github:org/alpha', 'github:org/beta'] })}\n`,
      'utf8'
    )

    let activeTarget = realTarget
    try {
      await symlink(realTarget, filePath)
    } catch (error) {
      // Unprivileged Windows environments without Developer Mode cannot create file symlinks; fall back to direct file.
      if (process.platform === 'win32') {
        await writeFile(
          filePath,
          `${JSON.stringify({ version: 1, projects: ['github:org/alpha', 'github:org/beta'] })}\n`,
          'utf8'
        )
        activeTarget = filePath
      } else {
        throw error
      }
    }

    const events: { status: string; exists: boolean; projects: readonly string[] }[] = []
    const sync = new ProjectOrderFileSync({
      homePath: home,
      onOrderChanged: (state) =>
        events.push({ status: state.status, exists: state.exists, projects: state.projects }),
      debounceMs: 25
    })
    activeSyncs.push(sync)
    await sync.start()

    await writeFile(
      activeTarget,
      `${JSON.stringify({ version: 1, projects: ['github:org/beta', 'github:org/alpha'] })}\n`,
      'utf8'
    )
    await vi.waitFor(() => {
      expect(events.some((event) => event.projects[0] === 'github:org/beta')).toBe(true)
    })
    expect(sync.getCanonicalOrder()).toEqual(['github:org/beta', 'github:org/alpha'])

    await unlink(filePath)
    await vi.waitFor(() => {
      expect(events.some((event) => !event.exists)).toBe(true)
    })
    expect(await sync.recordOrder(['github:org/alpha', 'github:org/beta'])).toMatchObject({
      status: 'missing',
      exists: false,
      written: false
    })

    // Replacing ~/.orca with a fresh directory inode must rebind the watcher and see new files.
    await rm(join(home, '.orca'), { recursive: true, force: true })
    await mkdir(join(home, '.orca'), { recursive: true })
    await writeFile(
      filePath,
      `${JSON.stringify({ version: 1, projects: ['github:org/recreated'] })}\n`,
      'utf8'
    )
    await vi.waitFor(() => {
      expect(events.some((event) => event.projects[0] === 'github:org/recreated')).toBe(true)
    })

    // Multi-hop dangling symlink chain must watch the final missing target directory (when symlinks are supported).
    if (activeTarget !== filePath) {
      const hopDir = join(home, 'links')
      const finalDir = join(home, 'final-sync')
      await mkdir(hopDir, { recursive: true })
      await mkdir(finalDir, { recursive: true })
      const finalTarget = join(finalDir, 'order.json')
      const midLink = join(hopDir, 'order.json')
      await unlink(filePath)
      await symlink(finalTarget, midLink)
      await symlink(midLink, filePath)
      await vi.waitFor(() => {
        expect(sync.getCanonicalOrder()).toEqual([])
      })
      await writeFile(
        finalTarget,
        `${JSON.stringify({ version: 1, projects: ['github:org/multi-hop'] })}\n`,
        'utf8'
      )
      await vi.waitFor(() => {
        expect(sync.getCanonicalOrder()).toEqual(['github:org/multi-hop'])
      })

      // Repointing only the middle link, at a target several missing directories deep, must be seen.
      const deepDir = join(home, 'cloud', 'a', 'b', 'c', 'd')
      await mkdir(join(home, 'cloud'))
      await unlink(midLink)
      await symlink(join(deepDir, 'order.json'), midLink)
      await vi.waitFor(() => {
        expect(sync.getCanonicalOrder()).toEqual([])
      })
      await mkdir(deepDir, { recursive: true })
      await writeFile(
        join(deepDir, 'order.json'),
        `${JSON.stringify({ version: 1, projects: ['github:org/deep'] })}\n`,
        'utf8'
      )
      await vi.waitFor(() => {
        expect(sync.getCanonicalOrder()).toEqual(['github:org/deep'])
      })
    }
  })

  it('exposes invalid status without overwriting a malformed project-order.json file', async () => {
    const home = await createTempHome()
    await mkdir(join(home, '.orca'), { recursive: true })
    const filePath = join(home, '.orca', 'project-order.json')
    await writeFile(filePath, '{ broken json', 'utf8')

    const sync = new ProjectOrderFileSync({ homePath: home, debounceMs: 25 })
    activeSyncs.push(sync)
    await sync.start()

    const state = await sync.getState()
    expect(state).toMatchObject({ status: 'invalid', exists: true, projects: [] })
    const recorded = await sync.recordOrder(['github:org/alpha'])
    expect(recorded).toMatchObject({
      status: 'invalid',
      exists: true,
      projects: [],
      written: false
    })
    expect(await readFile(filePath, 'utf8')).toBe('{ broken json')
  })
})
