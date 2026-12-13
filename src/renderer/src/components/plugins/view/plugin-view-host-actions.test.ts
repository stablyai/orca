import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import {
  openBotHomeFromRequest,
  openFolderWorkspace,
  openWorkspaceOnHost
} from './plugin-view-host-actions'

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

const REMOTE_HOST = 'runtime:homelab-backend-tailscale'
const OTHER_REMOTE_HOST = 'runtime:other-server'

describe('openWorkspaceOnHost', () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState(), true)
    useAppStore.setState({
      activeView: 'terminal',
      runtimeEnvironments: [
        publicRuntimeEnvironment({ id: 'homelab-backend-tailscale', name: 'Homelab' })
      ],
      worktreesByRepo: {
        [REPO]: [
          makeWorktree({ id: WORKTREE_A, repoId: REPO, path: '/local/a', hostId: 'local' }),
          makeWorktree({
            id: WORKTREE_A,
            repoId: REPO,
            path: '/remote/a',
            hostId: REMOTE_HOST
          })
        ]
      },
      folderWorkspaces: [
        makeFolderWorkspace({ id: FOLDER, folderPath: '/local/f', executionHostId: 'local' }),
        makeFolderWorkspace({
          id: FOLDER,
          folderPath: '/remote/f',
          executionHostId: REMOTE_HOST
        })
      ]
    })
  })
  afterEach(() => {
    setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
    publishBots([])
  })

  it('activates only the copy belonging to hostId when two hosts share a worktree or folder id', () => {
    expect(
      openWorkspaceOnHost({
        kind: 'open-workspace',
        requestId: 'req-wt',
        workspaceId: WORKTREE_A,
        hostId: REMOTE_HOST
      })
    ).toEqual({ requestId: 'req-wt', ok: true })
    expect(useAppStore.getState().activeWorktreeId).toBe(WORKTREE_A)
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(REMOTE_HOST)

    expect(
      openWorkspaceOnHost({
        kind: 'open-workspace',
        requestId: 'req-folder',
        workspaceId: folderWorkspaceKey(FOLDER),
        hostId: REMOTE_HOST
      })
    ).toEqual({ requestId: 'req-folder', ok: true })
    expect(useAppStore.getState().activeWorktreeId).toBe(folderWorkspaceKey(FOLDER))
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(REMOTE_HOST)
  })

  it('distinguishes unknown hosts (host_not_found) from missing workspaces on a known host', () => {
    expect(
      openWorkspaceOnHost({
        kind: 'open-workspace',
        requestId: 'req-unknown-host',
        workspaceId: WORKTREE_A,
        hostId: OTHER_REMOTE_HOST
      })
    ).toMatchObject({ requestId: 'req-unknown-host', ok: false, code: 'host_not_found' })

    expect(
      openWorkspaceOnHost({
        kind: 'open-workspace',
        requestId: 'req-missing-ws',
        workspaceId: 'missing-wt',
        hostId: REMOTE_HOST
      })
    ).toMatchObject({ requestId: 'req-missing-ws', ok: false, code: 'workspace_not_found' })
  })
})

describe('openBotHomeFromRequest', () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState(), true)
    useAppStore.setState({
      activeView: 'terminal',
      folderWorkspaces: [
        makeFolderWorkspace({
          id: 'bot-home-remote',
          folderPath: '/srv/bots/home',
          executionHostId: REMOTE_HOST
        })
      ]
    })
    setBotHostListing({
      hosts: [
        { hostId: 'local', state: 'live' },
        { hostId: REMOTE_HOST, state: 'live' },
        { hostId: OTHER_REMOTE_HOST, state: 'live' }
      ],
      updateNeeded: []
    })
  })
  afterEach(() => {
    setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
    publishBots([])
  })

  it('refuses ambiguous bot ids across hosts without hostId, and opens the named host when given', async () => {
    publishBots(
      [makeTestBot({ id: 'bot-1', folderWorkspaceId: 'bot-home-local' })],
      undefined,
      'local'
    )
    publishBots(
      [makeTestBot({ id: 'bot-1', folderWorkspaceId: 'bot-home-remote' })],
      undefined,
      REMOTE_HOST
    )

    await expect(
      openBotHomeFromRequest({ kind: 'open-bot', requestId: 'req-ambig', botId: 'bot-1' })
    ).resolves.toMatchObject({ requestId: 'req-ambig', ok: false, code: 'ambiguous_bot' })

    await expect(
      openBotHomeFromRequest({
        kind: 'open-bot',
        requestId: 'req-paired',
        botId: 'bot-1',
        hostId: REMOTE_HOST
      })
    ).resolves.toEqual({ requestId: 'req-paired', ok: true })
    expect(useAppStore.getState().activeWorktreeId).toBe(folderWorkspaceKey('bot-home-remote'))
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(REMOTE_HOST)
  })

  it('reports host_not_found for an unlisted host', async () => {
    await expect(
      openBotHomeFromRequest({
        kind: 'open-bot',
        requestId: 'req-no-host',
        botId: 'bot-1',
        hostId: 'runtime:disconnected'
      })
    ).resolves.toMatchObject({ requestId: 'req-no-host', ok: false, code: 'host_not_found' })
  })
})
