import { describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { pauseForFolderConfirmation, reportNonGitFolderAdd } from './non-git-folder-confirmation'

const toastError = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { error: toastError } }))

function repo(kind: Repo['kind']): Repo {
  return {
    id: `repo-${kind}`,
    path: '/work/repo',
    displayName: 'repo',
    badgeColor: '#000',
    addedAt: 0,
    kind
  }
}

const childFolderScan = {
  selectedPath: '/work/repo/packages/web',
  selectedPathKind: 'git_repo' as const,
  gitRootPath: '/work/repo'
}

function confirmWith(added: Repo | null, isCurrentAdd = true) {
  let modalData: Record<string, unknown> = {}
  const openModal = vi.fn((_modal: string, data?: Record<string, unknown>) => {
    modalData = data ?? {}
  })
  const completeGitRepoAdd = vi.fn(async () => {})
  const paused = pauseForFolderConfirmation(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the confirmation only calls openModal with a modal name and its data.
    openModal as never,
    childFolderScan.selectedPath,
    childFolderScan,
    { runtimeEnvironmentId: null, isCurrentAdd: () => isCurrentAdd, completeGitRepoAdd }
  )
  reportNonGitFolderAdd(modalData, Promise.resolve(added))
  return { paused, completeGitRepoAdd, modalData }
}

describe('pauseForFolderConfirmation', () => {
  it('finishes the add when Open Repository adds the enclosing repository', async () => {
    const { paused, completeGitRepoAdd, modalData } = confirmWith(repo('git'))

    expect(modalData.enclosingGitRoot).toBe('/work/repo')
    await expect(paused.projectAdded).resolves.toEqual({ repo: repo('git') })
    expect(completeGitRepoAdd).toHaveBeenCalledWith('repo-git', 'local')
  })

  it('leaves a folder add to the dialog', async () => {
    const { paused, completeGitRepoAdd } = confirmWith(repo('folder'))

    await expect(paused.projectAdded).resolves.toEqual({ repo: repo('folder') })
    expect(completeGitRepoAdd).not.toHaveBeenCalled()
  })

  it('does not finish a repository add that a newer add replaced', async () => {
    const { paused, completeGitRepoAdd } = confirmWith(repo('git'), false)

    await paused.projectAdded
    expect(completeGitRepoAdd).not.toHaveBeenCalled()
  })

  it('reports a failed add instead of leaving the rejection unhandled', async () => {
    let modalData: Record<string, unknown> = {}
    const paused = pauseForFolderConfirmation(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the confirmation only calls openModal with a modal name and its data.
      ((_modal: string, data?: Record<string, unknown>) => {
        modalData = data ?? {}
      }) as never,
      childFolderScan.selectedPath,
      childFolderScan,
      { runtimeEnvironmentId: null, isCurrentAdd: () => true, completeGitRepoAdd: vi.fn() }
    )
    reportNonGitFolderAdd(modalData, Promise.reject(new Error('Host unavailable')))

    await expect(paused.projectAdded).resolves.toBeNull()
    expect(toastError).toHaveBeenCalledWith('Host unavailable')
  })
})
