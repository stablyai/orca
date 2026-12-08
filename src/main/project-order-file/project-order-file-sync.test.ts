import { mkdtemp, mkdir, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PersistedUIState } from '../../shared/orca-profiles/persisted-ui-state-types'
import type { Repo } from '../../shared/repository/repo-types'
import { ProjectOrderFileSync, type ProjectOrderFileStoreAdapter } from './project-order-file-sync'

function makeRepo(id: string, name: string, owner?: string): Repo {
  return {
    id,
    path: `/repos/${id}`,
    displayName: name,
    badgeColor: '#6b7280',
    addedAt: 1,
    ...(owner ? { upstream: { owner, repo: name } } : { kind: 'folder' as const })
  }
}

function makeFakeStore(
  initialRepos: Repo[],
  initialManualOrder: PersistedUIState['manualRepoOrder'] = []
) {
  let repos = [...initialRepos]
  let ui: Pick<PersistedUIState, 'manualRepoOrder'> = { manualRepoOrder: initialManualOrder }
  const writeListeners = new Set<(domains: readonly string[]) => void>()

  const store: ProjectOrderFileStoreAdapter & {
    setRepos: (next: Repo[]) => void
    getManualRepoOrder: () => PersistedUIState['manualRepoOrder']
  } = {
    getRepos: () => repos,
    getUI: () => ui,
    updateUI: (updates) => {
      ui = { ...ui, ...updates }
    },
    onStateWritten: (listener) => {
      writeListeners.add(listener)
      return () => {
        writeListeners.delete(listener)
      }
    },
    setRepos: (next) => {
      repos = next
      for (const listener of writeListeners) {
        listener(['repos'])
      }
    },
    getManualRepoOrder: () => ui.manualRepoOrder
  }
  return store
}

async function waitForCondition(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('Timed out waiting for condition')
}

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
  it('is strictly opt-in: never creates ~/.orca/project-order.json when absent', async () => {
    const home = await createTempHome()
    const repoA = makeRepo('a', 'alpha', 'org')
    const repoB = makeRepo('b', 'beta', 'org')
    const store = makeFakeStore(
      [repoA, repoB],
      [
        { hostId: 'local', repoId: 'a' },
        { hostId: 'local', repoId: 'b' }
      ]
    )

    const sync = new ProjectOrderFileSync({ homePath: home, store, debounceMs: 25 })
    activeSyncs.push(sync)
    await sync.start()

    expect(await sync.getState()).toEqual({ exists: false, projects: [] })
    expect(await sync.recordOrder(['github:org/beta', 'github:org/alpha'])).toEqual({
      exists: false,
      projects: []
    })
    await expect(readFile(sync.getFilePath(), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    expect(store.getManualRepoOrder()).toEqual([
      { hostId: 'local', repoId: 'a' },
      { hostId: 'local', repoId: 'b' }
    ])
  })

  it('applies file order at startup while preserving remote-host manualRepoOrder entries, and merges partial drags', async () => {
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
      'utf8'
    )

    const repoA = makeRepo('a', 'alpha', 'org')
    const repoB = makeRepo('b', 'beta', 'org')
    const store = makeFakeStore(
      [repoA, repoB],
      [
        { hostId: 'local', repoId: 'a' },
        { hostId: 'runtime:home', repoId: 'remote-1' },
        { hostId: 'local', repoId: 'b' }
      ]
    )
    const onStoreApplied = vi.fn()
    const onChanged = vi.fn()

    const sync = new ProjectOrderFileSync({
      homePath: home,
      store,
      onOrderChanged: onChanged,
      onStoreManualOrderApplied: onStoreApplied,
      debounceMs: 25
    })
    activeSyncs.push(sync)
    await sync.start()

    // Local repos are reordered per file; runtime:home entry stays intact.
    expect(store.getManualRepoOrder()).toEqual([
      { hostId: 'local', repoId: 'b' },
      { hostId: 'runtime:home', repoId: 'remote-1' },
      { hostId: 'local', repoId: 'a' }
    ])
    expect(onStoreApplied).toHaveBeenCalledTimes(1)

    // Dragging on this machine preserves 'github:org/other-pc-only' and customMeta.
    const recorded = await sync.recordOrder(['github:org/alpha', 'github:org/beta'])
    expect(recorded).toEqual({
      exists: true,
      projects: ['github:org/other-pc-only', 'github:org/alpha', 'github:org/beta']
    })

    const saved = JSON.parse(await readFile(filePath, 'utf8'))
    expect(saved).toEqual({
      version: 1,
      projects: ['github:org/other-pc-only', 'github:org/alpha', 'github:org/beta'],
      customMeta: true
    })

    // Self-write must not echo back as an external change event.
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('watches symlinked targets for external edits and handles deletion cleanly', async () => {
    const home = await createTempHome()
    const dotfilesDir = join(home, 'dotfiles')
    await mkdir(join(home, '.orca'), { recursive: true })
    await mkdir(dotfilesDir, { recursive: true })
    const realTarget = join(dotfilesDir, 'project-order.json')
    const symlinkPath = join(home, '.orca', 'project-order.json')
    await writeFile(
      realTarget,
      `${JSON.stringify({ version: 1, projects: ['github:org/alpha', 'github:org/beta'] })}\n`,
      'utf8'
    )
    await symlink(realTarget, symlinkPath)

    const repoA = makeRepo('a', 'alpha', 'org')
    const repoB = makeRepo('b', 'beta', 'org')
    const store = makeFakeStore([repoA, repoB])
    const events: { exists: boolean; projects: readonly string[] }[] = []

    const sync = new ProjectOrderFileSync({
      homePath: home,
      store,
      onOrderChanged: (state) => events.push(state),
      debounceMs: 25
    })
    activeSyncs.push(sync)
    await sync.start()

    // External tool updates the symlink target.
    await writeFile(
      realTarget,
      `${JSON.stringify({ version: 1, projects: ['github:org/beta', 'github:org/alpha'] })}\n`,
      'utf8'
    )
    await waitForCondition(() => events.length >= 1)
    expect(events.at(-1)).toEqual({
      exists: true,
      projects: ['github:org/beta', 'github:org/alpha']
    })
    expect(store.getManualRepoOrder()).toEqual([
      { hostId: 'local', repoId: 'b' },
      { hostId: 'local', repoId: 'a' }
    ])

    // Deleting the symlink disables sync and never recreates it.
    await unlink(symlinkPath)
    await waitForCondition(() => events.some((event) => !event.exists))
    expect(await sync.recordOrder(['github:org/alpha', 'github:org/beta'])).toEqual({
      exists: false,
      projects: []
    })
  })

  it('never overwrites a malformed project-order.json file on drag', async () => {
    const home = await createTempHome()
    await mkdir(join(home, '.orca'), { recursive: true })
    const filePath = join(home, '.orca', 'project-order.json')
    await writeFile(filePath, '{ broken json', 'utf8')

    const sync = new ProjectOrderFileSync({
      homePath: home,
      store: makeFakeStore([makeRepo('a', 'alpha', 'org')]),
      debounceMs: 25
    })
    activeSyncs.push(sync)
    await sync.start()
    await sync.recordOrder(['github:org/alpha'])

    expect(await readFile(filePath, 'utf8')).toBe('{ broken json')
  })
})
