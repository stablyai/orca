// A moved project's chats survive its retained row's removal and the next load's residue sweep.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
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

it("keeps tabs that may be a moved project's, and drops ordinary ones, when one move record is unreadable", async () => {
  // Not in the moved-chat record: it may be the project the unreadable move names.
  const unproven = 'unproven::\\\\wsl.localhost\\Ubuntu\\home\\dev\\unproven'
  const windows = 'windows::C:\\dev\\windows'
  const tab = (id: string, worktreeId: string, contentType: Tab['contentType']): Tab => ({
    ...chatTab(worktreeId),
    id,
    contentType
  })
  const state = JSON.parse(profile(true, false))
  const saved = {
    [MOVED_REPO_WORKTREE_ID]: [
      tab('chat', MOVED_REPO_WORKTREE_ID, 'agent-session'),
      tab('editor', MOVED_REPO_WORKTREE_ID, 'editor')
    ],
    [unproven]: [tab('kept', unproven, 'editor'), tab('closed', unproven, 'editor')],
    [windows]: [tab('windows', windows, 'editor')]
  }
  const store = await openTopologyStore(
    await setUp({ unreadableJournal: true }),
    JSON.stringify({
      ...state,
      workspaceSession: { ...state.workspaceSession, unifiedTabs: saved }
    })
  )
  const save = (unifiedTabs: Record<string, Tab[]>) => {
    store.setWorkspaceSession({ ...store.getWorkspaceSession(), unifiedTabs })
    return Object.fromEntries(
      Object.entries(store.getWorkspaceSession().unifiedTabs ?? {}).map(([id, tabs]) => [
        id,
        tabs.map((entry) => entry.id).toSorted()
      ])
    )
  }

  expect(
    save({
      [MOVED_REPO_WORKTREE_ID]: [
        tab('chat', MOVED_REPO_WORKTREE_ID, 'agent-session'),
        tab('new-chat', MOVED_REPO_WORKTREE_ID, 'agent-session')
      ],
      [unproven]: [tab('kept', unproven, 'editor')]
    })
  ).toEqual({ [MOVED_REPO_WORKTREE_ID]: ['chat', 'editor', 'new-chat'], [unproven]: ['kept'] })
  expect(save({})).toEqual({
    [MOVED_REPO_WORKTREE_ID]: ['chat', 'editor', 'new-chat'],
    [unproven]: ['kept']
  })
})

describe('with one move record unreadable and the move not in the moved-chat record', () => {
  const REPO_PATH = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\unproven'
  const MAIN = `unproven::${REPO_PATH}`
  const ON_DRIVE = 'unproven::C:\\trees\\wt'
  const WINDOWS = 'windows::C:\\dev\\windows'
  const workspaces = [MAIN, ON_DRIVE, WINDOWS]
  const byWorkspace = <T>(value: (workspace: string, index: number) => T): Record<string, T> =>
    Object.fromEntries(workspaces.map((id, index) => [id, value(id, index)]))

  async function openStore(contentType: 'terminal' | 'editor' = 'terminal') {
    const state = JSON.parse(profile(true, false))
    return openTopologyStore(
      await setUp({ unreadableJournal: true }),
      JSON.stringify({
        ...state,
        repos: [...state.repos, repo('unproven', REPO_PATH), repo('windows', 'C:\\dev\\windows')],
        workspaceSession: {
          ...state.workspaceSession,
          tabsByWorktree: byWorkspace((worktreeId, index) =>
            contentType === 'editor'
              ? []
              : [
                  {
                    id: `t${index}`,
                    ptyId: null,
                    worktreeId,
                    title: 'Terminal',
                    customTitle: null,
                    color: null,
                    sortOrder: 0,
                    createdAt: 0
                  }
                ]
          ),
          unifiedTabs: byWorkspace((worktreeId, index) => [
            {
              ...chatTab(worktreeId),
              id: `t${index}`,
              entityId: `t${index}`,
              groupId: `g${index}`,
              contentType
            }
          ]),
          tabGroups: byWorkspace((worktreeId, index) => [
            { id: `g${index}`, worktreeId, activeTabId: `t${index}`, tabOrder: [`t${index}`] }
          ])
        }
      })
    )
  }
  type Store = Awaited<ReturnType<typeof openStore>>
  const savedTabs = (store: Store, workspace: string): string[] => {
    const session = store.getWorkspaceSession()
    return [
      ...(session.unifiedTabs?.[workspace] ?? []).map((tab) => tab.id),
      ...(session.tabsByWorktree[workspace] ?? []).map((tab) => tab.id)
    ]
  }

  it("keeps a WSL project's workspace on a Windows drive when a window save omits it", async () => {
    const store = await openStore()

    store.setWorkspaceSession({
      ...store.getWorkspaceSession(),
      tabsByWorktree: {},
      unifiedTabs: {},
      tabGroups: {}
    })

    expect(savedTabs(store, ON_DRIVE)).toEqual(['t1', 't1'])
    expect(savedTabs(store, WINDOWS)).toEqual([])
  })

  it('closes the last tab of a workspace for good', async () => {
    const store = await openStore()

    const reply = await store.applyLayoutCommand(
      { type: 'closeTabs', workspace: MAIN, tabIds: ['t0'], force: true },
      ['local']
    )

    expect(reply.ok).toBe(true)
    expect(savedTabs(store, MAIN)).toEqual([])
  })

  it('leaves no copy behind when the last tab moves to another workspace', async () => {
    const store = await openStore('editor')

    const reply = await store.applyLayoutCommand(
      {
        type: 'moveTabToWorkspace',
        workspace: MAIN,
        toWorkspace: WINDOWS,
        groupId: 'g2',
        tabs: [{ tabId: 't0', newTabId: 't0', newEntityId: '/notes.md' }]
      },
      ['local']
    )

    expect(reply).toMatchObject({ ok: true })
    expect(savedTabs(store, MAIN)).toEqual([])
    expect(savedTabs(store, WINDOWS)).toContain('t0')
  })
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
