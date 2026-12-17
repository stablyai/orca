import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Store } from '../../../persistence/loading-store/store'

const { startFolderRepoGitUpgradeWatch, stopFolderRepoGitUpgradeWatch } = vi.hoisted(() => ({
  startFolderRepoGitUpgradeWatch: vi.fn(),
  stopFolderRepoGitUpgradeWatch: vi.fn()
}))

vi.mock('./folder-repo-git-upgrade', () => ({
  startFolderRepoGitUpgradeWatch,
  stopFolderRepoGitUpgradeWatch
}))

import {
  startLazyFolderRepoGitUpgradeWatch,
  stopLazyFolderRepoGitUpgradeWatch
} from './lazy-folder-repo-git-upgrade'

describe('lazy folder repo git upgrade watch', () => {
  afterEach(() => {
    stopLazyFolderRepoGitUpgradeWatch()
    vi.useRealTimers()
  })

  it('does not hand a window that closed before a headless start to the loaded watch', async () => {
    vi.useFakeTimers()
    const repo: Repo = {
      id: 'folder-repo',
      path: '/projects/notes',
      displayName: 'notes',
      badgeColor: '#000000',
      addedAt: 0,
      kind: 'folder'
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lazy loader only reads repos.
    const store = { getRepos: () => [repo] } as unknown as Store
    let destroyed = false
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lazy loader only checks isDestroyed.
    const window = { isDestroyed: () => destroyed } as unknown as BrowserWindow

    startLazyFolderRepoGitUpgradeWatch(store, window)
    await vi.advanceTimersByTimeAsync(2_000)
    await vi.waitFor(() => expect(startFolderRepoGitUpgradeWatch).toHaveBeenCalledTimes(1))

    destroyed = true
    startLazyFolderRepoGitUpgradeWatch(store, null)

    expect(startFolderRepoGitUpgradeWatch).toHaveBeenLastCalledWith(store, null, { headless: true })
  })
})
