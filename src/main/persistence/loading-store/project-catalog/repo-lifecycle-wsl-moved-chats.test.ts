// A moved project's chats survive its retained row's removal and the next load's residue sweep.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '../../../../shared/orca-profiles/constants'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  MOVED_REPO_PATH,
  MOVED_REPO_WORKTREE_ID,
  seedRecordedWslMove
} from '../../__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import { repo, worktreeMeta } from '../../__fixtures__/wsl-mover/wsl-mover-profile-rows'
import { loadWslMoveFence } from '../../moving-wsl-projects/quiescence/wsl-move-scope-guard'
import {
  loadWslMovedChatRecord,
  WSL_MOVED_CHAT_RECORD_FILE
} from '../../moving-wsl-projects/desktop-state/wsl-moved-chat-record'
import {
  markWslMovedChatRecordUnreadable,
  rememberWslMovedChatRecord
} from '../../moving-wsl-projects/desktop-state/wsl-moved-chat-record-lookup'
import { captureNativeLocalWorktreeMetadataScanExpectation } from '../../tracking-repos/missing-local-worktree-metadata-pruning'
import { pruneMissingLocalWorktreeSessionsForRepo } from '../../tracking-repos/missing-local-worktree-session-pruning'
import {
  closeTrackedTopologyStores,
  emptyTerminalSessionProfile,
  openTopologyStore
} from '../../terminal-topology/testing/terminal-topology-profile-fixture'

const HOST = 'runtime:wsl-ubuntu'
const HOST_WORKTREE_ID = 'repo-1::/home/dev/repo-1'

function chatTab(worktreeId: string): Tab {
  return {
    id: `chat-${worktreeId.length}`,
    entityId: 'session-1',
    groupId: 'group-1',
    worktreeId,
    contentType: 'agent-session',
    label: 'Chat',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
}

// A visit entry is what a full removal collects a partition's owner keys from.
function sessionWith(base: WorkspaceSessionState, worktreeId: string): WorkspaceSessionState {
  return {
    ...base,
    unifiedTabs: { [worktreeId]: [chatTab(worktreeId)] },
    lastVisitedAtByWorktreeId: { [worktreeId]: 1 }
  }
}

/** The real profile shape: the local chats in workspaceSession, the host's own tabs in its partition. */
function profile(withRetainedRow: boolean, withHostPartition = true): string {
  const state = JSON.parse(emptyTerminalSessionProfile())
  return JSON.stringify({
    ...state,
    repos: withRetainedRow ? [repo('repo-1', MOVED_REPO_PATH)] : [],
    worktreeMeta: { [MOVED_REPO_WORKTREE_ID]: worktreeMeta('moved') },
    workspaceSession: sessionWith(state.workspaceSession, MOVED_REPO_WORKTREE_ID),
    // A paired host's saved partition alone keeps its repo ids from the sweep; one never opened has none.
    workspaceSessionsByHostId: withHostPartition
      ? { [HOST]: sessionWith(state.workspaceSession, HOST_WORKTREE_ID) }
      : {}
  })
}

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
  vi.restoreAllMocks()
})

async function setUp(options: { unreadableJournal?: boolean } = {}) {
  const seeded = await seedRecordedWslMove()
  cleanups.push(seeded.cleanup)
  if (options.unreadableJournal) {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    writeFileSync(join(seeded.userDataPath, 'orcad-migration-cutovers-wsl', 'corrupt.json'), '{')
    loadWslMoveFence(seeded.userDataPath)
  }
  const dir = mkdtempSync(join(tmpdir(), 'orca-moved-chat-removal-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  cleanups.push(closeTrackedTopologyStores)
  return dir
}

describe.each([
  ['a readable journal', false],
  ['an unreadable journal', true]
])("a moved project's chats with %s", (_label, unreadableJournal) => {
  it('survive the load sweep once the retained row is gone', async () => {
    const store = await openTopologyStore(await setUp({ unreadableJournal }), profile(false, false))

    // The sweep never counts the moved repo as deregistered, so none of its state goes.
    expect(store.getWorktreeMeta(MOVED_REPO_WORKTREE_ID)?.displayName).toBe('moved')
    expect(store.getWorkspaceSession().unifiedTabs?.[MOVED_REPO_WORKTREE_ID]).toHaveLength(1)
  })

  it('survive removing the retained row', async () => {
    const store = await openTopologyStore(await setUp({ unreadableJournal }), profile(true))

    store.removeProjectForHost({ id: 'repo-1', executionHostId: 'local' })

    expect(store.getRepos()).toEqual([])
    expect(store.getWorkspaceSession().unifiedTabs?.[MOVED_REPO_WORKTREE_ID]).toHaveLength(1)
    expect(store.getWorkspaceSession(HOST).unifiedTabs?.[HOST_WORKTREE_ID]).toHaveLength(1)
  })
})

it.each(['\\\\nas\\share\\wt', '\\\\wsl.localhost\\Debian\\home\\dev\\wt'])(
  'keeps the tabs and unsaved edits a move left here at %s',
  async (path) => {
    const id = `repo-1::${path}`
    const kept = {
      unifiedTabs: {
        [id]: [
          {
            ...chatTab(id),
            id: 'left-here',
            entityId: 'left-here',
            contentType: 'terminal' as const
          }
        ]
      },
      tabsByWorktree: {
        [id]: [
          {
            id: 'left-here',
            ptyId: null,
            worktreeId: id,
            title: 'Terminal',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 0
          }
        ]
      },
      openFilesByWorktree: {
        [id]: [
          {
            filePath: `${path}\\a.ts`,
            relativePath: 'a.ts',
            worktreeId: id,
            language: 'typescript',
            dirtyDraftContent: 'unsaved'
          }
        ]
      }
    }
    const saved = (withRetainedRow: boolean) => {
      const state = JSON.parse(profile(withRetainedRow, false))
      return JSON.stringify({
        ...state,
        worktreeMeta: { [id]: worktreeMeta('left here') },
        workspaceSession: { ...state.workspaceSession, ...kept }
      })
    }
    const expectKept = (session: WorkspaceSessionState) => {
      expect(session.tabsByWorktree[id]).toMatchObject([{ id: 'left-here' }])
      expect(session.openFilesByWorktree?.[id]).toEqual(kept.openFilesByWorktree[id])
    }
    const store = await openTopologyStore(await setUp(), saved(true))

    // The window shows no such workspace, so its next write names none.
    store.setWorkspaceSession({
      ...store.getWorkspaceSession(),
      unifiedTabs: {},
      tabsByWorktree: {},
      openFilesByWorktree: {}
    })
    expectKept(store.getWorkspaceSession())

    const row = repo('repo-1', MOVED_REPO_PATH)
    const state = {
      ...getDefaultPersistedState('/tmp'),
      repos: [row],
      // Without the draft, which alone would keep the workspace.
      workspaceSession: { ...store.getWorkspaceSession(), openFilesByWorktree: {} }
    }
    const scan = captureNativeLocalWorktreeMetadataScanExpectation(state, row)
    pruneMissingLocalWorktreeSessionsForRepo(state, scan, [id], 'win32')
    expect(state.workspaceSession.tabsByWorktree[id]).toHaveLength(1)

    store.removeProjectForHost({ id: 'repo-1', executionHostId: 'local' })
    expectKept(store.getWorkspaceSession())

    const rowless = await openTopologyStore(await setUp(), saved(false))
    expectKept(rowless.getWorkspaceSession())
    expect(rowless.getWorktreeMeta(id)?.displayName).toBe('left here')
  }
)

it("keeps a moved project's chats through the load sweep while the moved-chat record is unreadable", async () => {
  const dir = await setUp()
  // A fresh process knows no recorded project until it reads the record, and this one is corrupt.
  rememberWslMovedChatRecord([])
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const recordDir = mkdtempSync(join(tmpdir(), 'orca-unreadable-moved-record-'))
  cleanups.push(() => rmSync(recordDir, { recursive: true, force: true }))
  writeFileSync(join(recordDir, WSL_MOVED_CHAT_RECORD_FILE), '{')
  await loadWslMovedChatRecord(recordDir)

  const store = await openTopologyStore(dir, profile(false, false))

  expect(store.getWorktreeMeta(MOVED_REPO_WORKTREE_ID)?.displayName).toBe('moved')
  expect(store.getWorkspaceSession().unifiedTabs?.[MOVED_REPO_WORKTREE_ID]).toHaveLength(1)
})

it('keeps the load-time valid repo ids after a later read of the moved-chat record fails', async () => {
  const store = await openTopologyStore(await setUp(), profile(true))

  markWslMovedChatRecordUnreadable()

  expect(store.getLoadValidRepoIds()?.has('repo-1')).toBe(true)
})

it("keeps the host's own tabs of a removed row's repo while the moved-chat record is unreadable", async () => {
  const dir = await setUp()
  // A recorded project read before the record went bad would still be known; this one never was.
  rememberWslMovedChatRecord([])
  markWslMovedChatRecordUnreadable()
  const store = await openTopologyStore(dir, profile(true))

  store.removeProjectForHost({ id: 'repo-1', executionHostId: 'local' })

  expect(store.getWorkspaceSession(HOST).unifiedTabs?.[HOST_WORKTREE_ID]).toHaveLength(1)
})

it("keeps a row-less moved project's chats from a session write that never named it while the record is unreadable", async () => {
  const dir = await setUp()
  rememberWslMovedChatRecord([])
  markWslMovedChatRecordUnreadable()
  const store = await openTopologyStore(dir, profile(false))
  // The renderer listed no moved project, so its hydration dropped the workspace.
  const written = { ...store.getWorkspaceSession(), unifiedTabs: {} }

  store.setWorkspaceSession(written)

  expect(store.getWorkspaceSession().unifiedTabs?.[MOVED_REPO_WORKTREE_ID]).toHaveLength(1)
})

it("keeps the host's own tabs when only the journal names the repo moved", async () => {
  const dir = await setUp()
  // A readable record that lags the journal proves nothing about this repo.
  rememberWslMovedChatRecord([])
  const store = await openTopologyStore(dir, profile(true))

  store.removeProjectForHost({ id: 'repo-1', executionHostId: 'local' })

  expect(store.getWorkspaceSession(HOST).unifiedTabs?.[HOST_WORKTREE_ID]).toHaveLength(1)
})

describe('with neither the journal nor the record readable', () => {
  async function unreadableStore(state: string) {
    const dir = await setUp({ unreadableJournal: true })
    rememberWslMovedChatRecord([])
    markWslMovedChatRecordUnreadable()
    return openTopologyStore(dir, state)
  }

  it("keeps a removed repo's local tabs for the next provable sweep", async () => {
    const plain = 'plain::/home/dev/plain'
    const state = JSON.parse(profile(false, false))
    const store = await unreadableStore(
      JSON.stringify({
        ...state,
        repos: [repo('plain', '/home/dev/plain')],
        workspaceSession: sessionWith(state.workspaceSession, plain)
      })
    )

    store.removeProjectForHost({ id: 'plain', executionHostId: 'local' })

    expect(store.getWorkspaceSession().unifiedTabs?.[plain]).toHaveLength(1)
  })

  it('keeps a WSL workspace a session write omits, and drops an ordinary one', async () => {
    const plain = 'plain::/home/dev/plain'
    const state = JSON.parse(profile(false, false))
    const store = await unreadableStore(
      JSON.stringify({
        ...state,
        workspaceSession: {
          ...sessionWith(state.workspaceSession, MOVED_REPO_WORKTREE_ID),
          unifiedTabs: {
            [MOVED_REPO_WORKTREE_ID]: [chatTab(MOVED_REPO_WORKTREE_ID)],
            [plain]: [chatTab(plain)]
          }
        }
      })
    )

    // Hydration dropped both workspaces' tabs; the renderer keeps visit entries wholesale.
    store.setWorkspaceSession({ ...store.getWorkspaceSession(), unifiedTabs: {} })

    expect(store.getWorkspaceSession().unifiedTabs?.[MOVED_REPO_WORKTREE_ID]).toHaveLength(1)
    expect(store.getWorkspaceSession().unifiedTabs?.[plain]).toBeUndefined()
  })
})

it.each([
  ['named with its server', HOST],
  ['reopened without a host', null]
])("keeps a paired server's active workspace %s, and its settings", async (_label, activeHost) => {
  const paired = 'paired::/home/dev/app'
  const removed = 'removed::/home/dev/old'
  const state = JSON.parse(emptyTerminalSessionProfile())
  const store = await openTopologyStore(
    await setUp(),
    JSON.stringify({
      ...state,
      repos: [],
      ui: {
        ...state.ui,
        filterRepoIds: ['paired', 'removed'],
        notificationsMutedByWorktree: { [paired]: true, [removed]: true }
      },
      // The server owns its layout, so this computer saves no partition or tabs for it.
      workspaceSession: {
        ...state.workspaceSession,
        activeWorktreeId: paired,
        activeWorkspaceKey: `worktree:${paired}`,
        activeWorkspaceExecutionHostId: activeHost,
        lastVisitedAtByWorktreeId: { [removed]: 1 }
      }
    })
  )

  expect(store.getWorkspaceSession().activeWorktreeId).toBe('paired::/home/dev/app')
  expect(store.getUI().filterRepoIds).toEqual(['paired'])
  expect(store.getUI().notificationsMutedByWorktree).toEqual({ 'paired::/home/dev/app': true })
})
