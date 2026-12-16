import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { openFolderWorkspace, openLocalWorkspace } from './plugin-view-host-actions'
import {
  PLUGIN_VIEW_NOT_LOCAL_CODE,
  PLUGIN_VIEW_OWNED_ELSEWHERE_CODE
} from '../../../../../shared/plugins/view/plugin-view-protocol'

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

/** A git workspace of another host, as a `workspace.list` row names it. */
const REMOTE_WORKTREE = `${REPO}::/work/remote`

function openGitWorkspace(workspaceId: string) {
  return openLocalWorkspace({ kind: 'open-workspace', requestId: 'request-1', workspaceId })
}

describe('openLocalWorkspace', () => {
  beforeEach(() => {
    seedVisitedWorktrees()
    useAppStore.setState({
      worktreesByRepo: {
        [REPO]: [
          ...(useAppStore.getState().worktreesByRepo[REPO] ?? []),
          makeWorktree({
            id: REMOTE_WORKTREE,
            repoId: REPO,
            path: '/work/remote',
            hostId: 'ssh:builder'
          })
        ]
      }
    })
  })

  it('shows a workspace this machine runs, joining back/forward history', () => {
    expect(openGitWorkspace(WORKTREE_A)).toEqual({ requestId: 'request-1', ok: true })

    const opened = useAppStore.getState()
    expect(opened.activeWorktreeId).toBe(WORKTREE_A)
    opened.goBackWorktree()
    expect(useAppStore.getState().activeWorktreeId).toBe(WORKTREE_B)
  })

  it('leaves a workspace of another host to the runtime rather than refusing it', () => {
    expect(openGitWorkspace(REMOTE_WORKTREE)).toMatchObject({
      requestId: 'request-1',
      ok: false,
      code: PLUGIN_VIEW_NOT_LOCAL_CODE
    })
    expect(useAppStore.getState().activeWorktreeId).toBe(WORKTREE_B)
  })

  it('refuses a workspace this window does not list', () => {
    expect(openGitWorkspace(`${REPO}::/work/missing`)).toMatchObject({
      ok: false,
      code: 'workspace_not_found'
    })
  })

  it('reports a workspace another window owns distinctly from one that is missing', () => {
    // The owner drops a local activation while a remote environment is active, so success would lie.
    const previous = useAppStore.getState()
    useAppStore.setState({
      setActiveWorktree: () => false
    })
    try {
      expect(openGitWorkspace(WORKTREE_A)).toMatchObject({
        requestId: 'request-1',
        ok: false,
        code: PLUGIN_VIEW_OWNED_ELSEWHERE_CODE
      })
    } finally {
      useAppStore.setState(previous, true)
    }
  })

  it('still switches while a remote runtime environment is active', () => {
    // #70898: the runtime's local activation reads as a local event and an active environment drops it.
    useAppStore.setState((s) => ({
      settings: { ...s.settings!, activeRuntimeEnvironmentId: 'env-remote' }
    }))

    expect(openGitWorkspace(WORKTREE_A)).toEqual({ requestId: 'request-1', ok: true })
    expect(useAppStore.getState().activeWorktreeId).toBe(WORKTREE_A)
  })
})
