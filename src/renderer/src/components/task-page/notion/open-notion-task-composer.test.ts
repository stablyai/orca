import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { openNotionTaskComposer } from './open-notion-task-composer'

const openModal = vi.fn()

vi.mock('@/store', () => ({ useAppStore: { getState: () => ({ projectHostSetups: [] }) } }))
vi.mock('@/store/actions', () => ({
  appStoreActions: {
    recordFeatureInteraction: () => undefined,
    openModal: (...args: unknown[]) => openModal(...args)
  }
}))

const base = { displayName: 'synthetic', badgeColor: 'gray', addedAt: 0 }
const local: Repo = { ...base, id: 'local-repo', path: '/tmp/a' }
const remote: Repo = { ...base, id: 'remote-repo', path: '/tmp/b', connectionId: 'box' }
const task = { title: 'Synthetic task', url: 'https://www.notion.so/synthetic-1' }

function initialRepo(repos: Repo[], host: 'local' | 'ssh:box'): unknown {
  openNotionTaskComposer(task, repos, host)
  return openModal.mock.lastCall?.[1].initialRepoId
}

describe('openNotionTaskComposer', () => {
  beforeEach(() => openModal.mockClear())

  it('keeps a single selected repo, else follows the host the task was browsed on', () => {
    expect(initialRepo([local], 'ssh:box')).toBe('local-repo')
    expect(initialRepo([local, remote], 'ssh:box')).toBe('remote-repo')
    expect(initialRepo([local, remote], 'local')).toBeUndefined()
  })
})
