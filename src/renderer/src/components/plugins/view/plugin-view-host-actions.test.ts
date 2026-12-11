import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Worktree } from '../../../../../shared/worktree/types'
import { useAppStore } from '@/store'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'

const activate = vi.hoisted(() => vi.fn(async () => undefined))
vi.mock('@/lib/workspace/activation/sidebar-worktree-activation', () => ({
  activateWorktreeFromSidebar: activate
}))

import { openFolderWorkspace, openRuntimeWorktree } from './plugin-view-host-actions'

const REPO = 'repo-1'
const WORKTREE_A = `${REPO}::/work/a`
const WORKTREE_B = `${REPO}::/work/b`
const FOLDER = 'folder-f'

function seedVisitedWorktrees(): void {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({
    activeView: 'terminal',
    worktreesByRepo: {
      [REPO]: [
        makeWorktree({ id: WORKTREE_A, repoId: REPO, path: '/work/a' }),
        makeWorktree({ id: WORKTREE_B, repoId: REPO, path: '/work/b' })
      ]
    },
    folderWorkspaces: [makeFolderWorkspace({ id: FOLDER, folderPath: '/work/f' })]
  })
  for (const worktreeId of [WORKTREE_A, WORKTREE_B]) {
    useAppStore.getState().setActiveWorktree(worktreeId)
    useAppStore.getState().recordWorktreeVisit(worktreeId)
  }
}

function openFolder() {
  return openFolderWorkspace({
    kind: 'open-folder-workspace',
    requestId: 'request-1',
    folderWorkspaceId: FOLDER
  })
}

describe('openFolderWorkspace', () => {
  beforeEach(seedVisitedWorktrees)
  afterEach(() => publishBots([]))

  it('records the folder in back/forward history so Back returns to the previous workspace', () => {
    expect(openFolder()).toEqual({ requestId: 'request-1', ok: true })

    const opened = useAppStore.getState()
    expect(opened.activeWorktreeId).toBe(folderWorkspaceKey(FOLDER))
    expect(opened.worktreeNavHistory.at(-1)).toBe(folderWorkspaceKey(FOLDER))

    opened.goBackWorktree()

    const back = useAppStore.getState()
    expect(back.activeWorktreeId).toBe(WORKTREE_B)
    expect(back.worktreeNavHistory[back.worktreeNavHistoryIndex]).toBe(WORKTREE_B)
  })

  it('fails the call when the folder path is blocked', async () => {
    vi.stubGlobal('window', {
      api: {
        folderWorkspaces: {
          getPathStatus: async () => ({ path: '/work/f', exists: false, reason: 'missing' })
        }
      }
    })
    try {
      await useAppStore
        .getState()
        .fetchFolderWorkspacePathStatus(
          { scope: 'folder-workspace', folderWorkspaceId: FOLDER },
          { runtimeEnvironmentId: null }
        )

      expect(openFolder()).toMatchObject({
        requestId: 'request-1',
        ok: false,
        code: 'action_failed'
      })
      expect(useAppStore.getState().activeWorktreeId).toBe(WORKTREE_B)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("opens a bot's empty Home as the bot's page, without seeding a terminal", () => {
    publishBots([makeTestBot({ folderWorkspaceId: FOLDER })])

    expect(openFolder()).toEqual({ requestId: 'request-1', ok: true })

    const opened = useAppStore.getState()
    expect(opened.activeWorktreeId).toBe(folderWorkspaceKey(FOLDER))
    expect(opened.unifiedTabsByWorktree[folderWorkspaceKey(FOLDER)] ?? []).toHaveLength(0)
  })
})

const RUNTIME_WORKTREE = 'repo::/srv/w'

function openRuntime(hostId: `runtime:${string}`): ReturnType<typeof openRuntimeWorktree> {
  return openRuntimeWorktree({
    kind: 'open-runtime-worktree',
    requestId: 'r1',
    worktreeId: RUNTIME_WORKTREE,
    executionHostId: hostId
  })
}

function seedRuntimeRow(overrides: Partial<Worktree>): void {
  useAppStore.setState({
    worktreesByRepo: {
      repo: [makeWorktree({ id: RUNTIME_WORKTREE, repoId: 'repo', path: '/srv/w', ...overrides })]
    }
  })
}

describe('openRuntimeWorktree', () => {
  beforeEach(() => {
    activate.mockClear()
  })

  it("opens a paired server's own SSH worktree by its listed id", () => {
    seedRuntimeRow({ hostId: 'ssh:box', runtimeOwnerEnvironmentId: 'env1' })
    expect(openRuntime('runtime:env1')).toEqual({ requestId: 'r1', ok: true })
    expect(activate).toHaveBeenCalledWith(RUNTIME_WORKTREE, 'ssh:box')
  })

  it('refuses a same-id row owned by another server', () => {
    seedRuntimeRow({ hostId: 'ssh:box', runtimeOwnerEnvironmentId: 'env2' })
    expect(openRuntime('runtime:env1')).toMatchObject({ ok: false, code: 'workspace_not_found' })
    expect(activate).not.toHaveBeenCalled()
  })

  it('still opens a row whose hostId is the runtime host', () => {
    seedRuntimeRow({ hostId: 'runtime:env1' })
    expect(openRuntime('runtime:env1')).toEqual({ requestId: 'r1', ok: true })
    expect(activate).toHaveBeenCalledWith(RUNTIME_WORKTREE, 'runtime:env1')
  })
})
