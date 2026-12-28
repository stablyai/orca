import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as WorktreeListingModule from '../../../git/worktrees/catalog/worktree-listing'
import type * as WslUncAccessGateModule from '../../../wsl/filesystem/wsl-unc-access-gate'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'

const { readTranslatedWorktreeGraph, createLocalAdminFingerprintVerifier } = vi.hoisted(() => ({
  readTranslatedWorktreeGraph: vi.fn(),
  createLocalAdminFingerprintVerifier: vi.fn(() => undefined)
}))

vi.mock('../../../git/worktrees/catalog/worktree-list-reader', () => ({
  readTranslatedWorktreeGraph
}))
vi.mock('../../../git/worktrees/catalog/worktree-listing', async (importOriginal) => ({
  ...(await importOriginal<typeof WorktreeListingModule>()),
  annotateSparseCheckoutStatus: async (_repoPath: string, worktrees: GitWorktreeInfo[]) => worktrees
}))
vi.mock('./repo-worktree-admin-fingerprint', () => ({
  createLocalAdminFingerprintVerifier
}))
vi.mock('../../../wsl/filesystem/wsl-unc-access-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof WslUncAccessGateModule>()),
  blockedWslDistroForPath: vi.fn(async () => null)
}))

import { trackTerminalSpawnDispatch } from '../../../agent-launch/agent-launch-not-started'
import { isMissingGitBinaryError } from '../../../git/command-runner/process-capture/exec-error'
import { _resetWorktreeScanCacheForTests } from '../../../git/worktrees/catalog/worktree-scan-cache'
import {
  forgetWorktreeCatalogForRepo,
  invalidateWorktreeCatalogForRepo
} from '../../../workspaces/catalog/repo-worktree-catalog-owner'
import { setWorktreeCatalogRouteResolver } from '../../../workspaces/catalog/repo-worktree-catalog-route'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import {
  agentLaunchFailureCode,
  agentLaunchFailureMessage,
  launchFailureWithoutEffectsCode
} from '../../rpc/methods/agent-launch/agent-launch-failure-code'
import { mapRuntimeError } from '../../rpc/responses/rpc-response'
import {
  WORKSPACE_GIT_NOT_FOUND_CODE,
  WorkspaceGitNotFoundError
} from './workspace-selector-git-missing'

function spawnGitEnoent(command = 'git'): Error {
  return Object.assign(new Error(`spawn ${command} ENOENT`), {
    code: 'ENOENT',
    errno: -4058,
    syscall: `spawn ${command}`,
    path: command
  })
}

function makeMeta(instanceId: string, displayName: string): WorktreeMeta {
  return {
    instanceId,
    hostId: 'local',
    displayName,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0
  }
}

let repoSequence = 0
const createdRepoIds: string[] = []

function makeRepo(overrides: Partial<Repo> = {}): Repo {
  repoSequence += 1
  const id = overrides.id ?? `git-missing-repo-${repoSequence}`
  createdRepoIds.push(id)
  return {
    id,
    path: overrides.path ?? `/repos/git-missing-${repoSequence}`,
    displayName: overrides.displayName ?? `git-missing-${repoSequence}`,
    badgeColor: 'blue',
    addedAt: 0,
    kind: 'git',
    ...overrides
  }
}

function makeRuntime(repos: Repo[], worktreeMeta: Record<string, WorktreeMeta> = {}) {
  const store = partialRuntimeStore({
    getProjects: () => [],
    getProjectGroups: () => [],
    getRepos: () => repos,
    getRepo: (id) => repos.find((repo) => repo.id === id),
    getAllWorktreeMeta: () => worktreeMeta,
    getWorktreeMeta: (id) => worktreeMeta[id]
  })
  return new OrcaRuntimeService(store)
}

beforeEach(() => {
  vi.clearAllMocks()
  _resetWorktreeScanCacheForTests()
  setWorktreeCatalogRouteResolver(null)
})

afterEach(() => {
  for (const repoId of createdRepoIds.splice(0)) {
    forgetWorktreeCatalogForRepo(repoId)
  }
  _resetWorktreeScanCacheForTests()
  setWorktreeCatalogRouteResolver(null)
})

describe('isMissingGitBinaryError', () => {
  it('accepts missing git binaries across command spellings and paths', () => {
    expect(isMissingGitBinaryError(spawnGitEnoent('git'))).toBe(true)
    expect(isMissingGitBinaryError(spawnGitEnoent('git.exe'))).toBe(true)
    expect(isMissingGitBinaryError(spawnGitEnoent('C:\\Program Files\\Git\\cmd\\git.exe'))).toBe(
      true
    )
    expect(isMissingGitBinaryError(spawnGitEnoent('/usr/bin/git'))).toBe(true)
  })

  it('rejects missing cwd rewrites, non-git binaries, and other failures', () => {
    const missingCwd = Object.assign(new Error('Repository folder not found: /repos/deleted'), {
      code: 'ENOENT',
      syscall: 'spawn git',
      path: 'git'
    })
    expect(isMissingGitBinaryError(missingCwd)).toBe(false)
    expect(isMissingGitBinaryError(spawnGitEnoent('wsl.exe'))).toBe(false)
    expect(isMissingGitBinaryError(new Error('fatal: not a git repository'))).toBe(false)
    expect(
      isMissingGitBinaryError(
        Object.assign(new Error('spawn git EACCES'), { code: 'EACCES', syscall: 'spawn git' })
      )
    ).toBe(false)
    expect(isMissingGitBinaryError('spawn git ENOENT')).toBe(false)
  })
})

describe('missing Git selector classification', () => {
  it('throws git_not_found across targeted selectors and preserves it through RPC, CLI, and launch helpers', async () => {
    const repo = makeRepo({ displayName: 'MissingGitApp' })
    const worktreeId = `${repo.id}::${repo.path}`
    readTranslatedWorktreeGraph.mockRejectedValue(spawnGitEnoent())
    const runtime = makeRuntime([repo])

    const selectors = [
      `path:${repo.path}`,
      `id:${worktreeId}`,
      `name:${repo.displayName}`,
      repo.path,
      worktreeId,
      repo.displayName
    ]
    let caught: unknown
    for (const selector of selectors) {
      await expect(runtime.parts.catalog.showManagedWorktree(selector)).rejects.toSatisfy(
        (error: unknown) => {
          caught = error
          return (
            error instanceof WorkspaceGitNotFoundError &&
            error.code === WORKSPACE_GIT_NOT_FOUND_CODE &&
            error.message.includes(
              "Install Git or add the existing Git executable's directory to PATH, then restart Orca."
            ) &&
            error.data.repoId === repo.id &&
            error.data.repoPath === repo.path &&
            error.data.nextSteps[0] ===
              "Install Git or add the existing Git executable's directory to PATH, then restart Orca."
          )
        }
      )
    }

    // Stored metadata without a live row (e.g. archived checkout) still attributes identity: misses to missing Git.
    const archivedRepo = makeRepo({ displayName: 'ArchivedMetaRepo' })
    const archivedId = `${archivedRepo.id}::${archivedRepo.path}`
    const archivedRuntime = makeRuntime([archivedRepo], {
      [archivedId]: {
        ...makeMeta('inst-1', 'ArchivedCheckout'),
        archivedCheckout: { branch: 'main', archivedAt: 1 }
      }
    })
    await expect(
      archivedRuntime.parts.catalog.showManagedWorktree('identity:wt2:local:inst-1')
    ).rejects.toBeInstanceOf(WorkspaceGitNotFoundError)

    const rpcFailure = mapRuntimeError('req-1', { runtimeId: 'rt-1' }, caught)
    expect(rpcFailure.error).toMatchObject({
      code: 'git_not_found',
      data: {
        repoId: repo.id,
        repoPath: repo.path,
        nextSteps: [
          "Install Git or add the existing Git executable's directory to PATH, then restart Orca."
        ]
      }
    })

    const spawn = trackTerminalSpawnDispatch()
    expect(agentLaunchFailureCode(caught)).toBe('git_not_found')
    expect(agentLaunchFailureMessage(caught, 'existing')).toBe(
      caught instanceof Error ? caught.message : ''
    )
    expect(agentLaunchFailureMessage(caught, 'existing')).toContain(
      "Install Git or add the existing Git executable's directory to PATH, then restart Orca."
    )
    expect(launchFailureWithoutEffectsCode(caught, 'existing', spawn)).toBe('git_not_found')
    expect(launchFailureWithoutEffectsCode(caught, 'create-worktree', spawn)).toBeNull()
  })

  it('preserves recovery guidance when bounding a long git_not_found replay message', () => {
    const guidance =
      "Install Git or add the existing Git executable's directory to PATH, then restart Orca."
    const longPath = `/repos/${'a'.repeat(2400)}`
    const longError = new WorkspaceGitNotFoundError(`path:${longPath}`, {
      id: 'long-path-repo',
      path: longPath
    })
    expect(longError.message.length).toBeGreaterThan(4224)

    const bounded = agentLaunchFailureMessage(longError, 'existing')
    expect(bounded).toBeDefined()
    expect(bounded!.length).toBeLessThanOrEqual(4224)
    expect(bounded).toContain('Install Git')
    expect(bounded!.endsWith(guidance)).toBe(true)

    const asymmetricPath = `/repos/${'b'.repeat(4500)}`
    const asymmetricError = new WorkspaceGitNotFoundError('name:my-repo', {
      id: 'asymmetric-repo',
      path: asymmetricPath
    })
    const boundedAsymmetric = agentLaunchFailureMessage(asymmetricError, 'existing')
    expect(boundedAsymmetric).toBeDefined()
    expect(boundedAsymmetric!.length).toBeLessThanOrEqual(4224)
    expect(boundedAsymmetric).toContain('for workspace selector "name:my-repo"')
    expect(boundedAsymmetric!.endsWith(guidance)).toBe(true)
  })

  it('keeps selector_not_found for missing folders, unrelated selectors, non-Git errors, and recovery', async () => {
    const repo = makeRepo({ displayName: 'HealthyName' })
    const missingFolderError = Object.assign(
      new Error(`Repository folder not found: ${repo.path}`),
      { code: 'ENOENT', syscall: 'spawn git', path: 'git' }
    )
    readTranslatedWorktreeGraph.mockRejectedValueOnce(missingFolderError)
    const missingFolderRuntime = makeRuntime([repo])
    await expect(
      missingFolderRuntime.parts.catalog.showManagedWorktree(`path:${repo.path}`)
    ).rejects.toThrow('selector_not_found')

    forgetWorktreeCatalogForRepo(repo.id)
    readTranslatedWorktreeGraph.mockRejectedValue(spawnGitEnoent())
    const missingGitRuntime = makeRuntime([repo])
    for (const unrelated of [
      'path:/repos/other',
      'id:other::/repos/other',
      'name:other',
      'nonexistent-branch',
      'branch:main',
      'issue:42',
      'active',
      'folder:missing'
    ]) {
      await expect(missingGitRuntime.parts.catalog.showManagedWorktree(unrelated)).rejects.toThrow(
        'selector_not_found'
      )
    }

    // Non-missing-Git scan failure keeps selector_not_found.
    const notGitRepo = makeRepo()
    readTranslatedWorktreeGraph.mockRejectedValue(new Error('fatal: not a git repository'))
    const notGitRuntime = makeRuntime([notGitRepo])
    await expect(
      notGitRuntime.parts.catalog.showManagedWorktree(`path:${notGitRepo.path}`)
    ).rejects.toThrow('selector_not_found')

    // A later successful scan clears the previous missing-Git failure.
    const recoveredRepo = makeRepo()
    readTranslatedWorktreeGraph.mockRejectedValueOnce(spawnGitEnoent())
    const recoveredRuntime = makeRuntime([recoveredRepo])
    await expect(
      recoveredRuntime.parts.catalog.showManagedWorktree(`path:${recoveredRepo.path}`)
    ).rejects.toBeInstanceOf(WorkspaceGitNotFoundError)
    readTranslatedWorktreeGraph.mockResolvedValue([
      {
        path: `${recoveredRepo.path}/wt`,
        head: '1234567890abcdef1234567890abcdef12345678',
        branch: 'refs/heads/main',
        isBare: false,
        isMainWorktree: true
      }
    ])
    invalidateWorktreeCatalogForRepo(recoveredRepo.id)
    recoveredRuntime.parts.catalog.invalidateResolvedWorktreeCache()
    await expect(
      recoveredRuntime.parts.catalog.showManagedWorktree(`path:${recoveredRepo.path}`)
    ).rejects.toThrow('selector_not_found')
  })

  // WSL repos never attribute Windows host PATH absence.
  it.skipIf(process.platform !== 'win32')(
    'keeps selector_not_found for WSL repos when host Git is missing',
    async () => {
      readTranslatedWorktreeGraph.mockClear()
      const wslRepo = makeRepo({ path: '\\\\wsl.localhost\\Ubuntu\\home\\user\\repo' })
      readTranslatedWorktreeGraph.mockRejectedValue(spawnGitEnoent())
      const wslRuntime = makeRuntime([wslRepo])
      await expect(
        wslRuntime.parts.catalog.showManagedWorktree(`path:${wslRepo.path}`)
      ).rejects.toThrow('selector_not_found')
      expect(readTranslatedWorktreeGraph).toHaveBeenCalledTimes(1)
    }
  )
})
