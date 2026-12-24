import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import { detectRepoLocalMetadata } from '../../repository-icons/repo-icon-autodetect'
import type * as RepoIconAutodetect from '../../repository-icons/repo-icon-autodetect'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { partialRuntimeStore } from '../construction/test-context/runtime-store-partial-fixture'
import { RuntimeNestedRepoImport } from './runtime-nested-repo-import'

vi.mock('../../repository-icons/repo-icon-autodetect', async (importOriginal) => {
  const actual = await importOriginal<typeof RepoIconAutodetect>()
  return { ...actual, detectRepoLocalMetadata: vi.fn(actual.detectRepoLocalMetadata) }
})

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])

function storeWithRows(): RuntimeStore {
  const repos: Repo[] = []
  return partialRuntimeStore({
    getProjectGroups: () => [],
    getRepos: () => repos,
    addRepo: (repo) => {
      repos.push(repo)
    },
    createProjectGroup: vi.fn(),
    moveProjectToGroup: vi.fn()
  })
}

function importerFor(store: RuntimeStore): RuntimeNestedRepoImport {
  return new RuntimeNestedRepoImport({
    getStore: () => store,
    invalidateResolvedWorktrees: vi.fn(),
    invalidateWorktreeScan: vi.fn(),
    notifyReposChanged: vi.fn()
  })
}

describe('RuntimeNestedRepoImport', () => {
  let parentPath: string

  beforeEach(() => {
    parentPath = mkdtempSync(join(tmpdir(), 'runtime-nested-import-'))
    for (const name of ['with-logo', 'plain']) {
      execFileSync('git', ['init', '-q', join(parentPath, name)])
    }
    mkdirSync(join(parentPath, 'with-logo', 'public'))
    writeFileSync(join(parentPath, 'with-logo', 'public', 'logo.png'), PNG)
  })

  afterEach(() => {
    rmSync(parentPath, { recursive: true, force: true })
  })

  it('detects repository logos like the other registration paths', async () => {
    const store = storeWithRows()
    const result = await importerFor(store).import({
      parentPath,
      groupName: 'nested',
      projectPaths: [join(parentPath, 'with-logo'), join(parentPath, 'plain')],
      mode: 'separate'
    })

    expect(result.importedCount).toBe(2)
    const byName = new Map(store.getRepos().map((repo) => [repo.displayName, repo]))
    expect(byName.get('with-logo')?.repoIcon).toMatchObject({
      type: 'image',
      source: 'file',
      label: 'public/logo.png'
    })
    expect(byName.get('plain')?.repoIcon).toBeUndefined()
  })

  it('reuses a row added for the same folder while detection was pending', async () => {
    const store = storeWithRows()
    const plainPath = join(parentPath, 'plain')
    const concurrent: Repo = {
      id: 'concurrent',
      path: plainPath,
      displayName: 'plain',
      badgeColor: '#000000',
      addedAt: 0,
      kind: 'git'
    }
    vi.mocked(detectRepoLocalMetadata).mockImplementationOnce(async () => {
      store.addRepo(concurrent)
      return {}
    })

    const result = await importerFor(store).import({
      parentPath,
      groupName: 'nested',
      projectPaths: [plainPath],
      mode: 'separate'
    })

    expect(result).toMatchObject({ importedCount: 0, alreadyKnownCount: 1 })
    expect(result.projects).toEqual([
      { path: plainPath, projectId: 'concurrent', status: 'already-known' }
    ])
    expect(store.getRepos()).toEqual([concurrent])
  })
})
