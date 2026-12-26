// Closing a moved project's kept chat is saved; everything else the move left in its session stays.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { seedRecordedWslMove } from '../../../persistence/__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import {
  closeTrackedTopologyStores,
  emptyTerminalSessionProfile,
  openTopologyStore,
  reopenTopologyStore
} from '../../../persistence/terminal-topology/testing/terminal-topology-profile-fixture'
import { isWslMoveLayoutCommandRefused } from '../../../persistence/moving-wsl-projects/desktop-state/wsl-move-layout-refusal'
import type { WslMovedProject } from '../../../../shared/wsl-move/wsl-moved-project'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { applyWindowLayoutCommand } from '../../terminal/layout/runtime-layout-apply'
import { RuntimeWorkspaceSessionController } from '../../workspaces/session-hosts/runtime-workspace-session-controller'
import { createRuntimeChatTabLayoutQueue } from './startup-chat-tab-batch'

const KEY = 'folder:folder-1'
const TABS = ['term-1', 'chat-1', 'chat-2', 'chat-3']

function profileWithMovedFolder(): string {
  const profile = JSON.parse(emptyTerminalSessionProfile())
  const tab = (id: string, sortOrder: number) => ({
    id,
    entityId: id.replace('chat-', 'session-'),
    groupId: 'group-1',
    worktreeId: KEY,
    contentType: id.startsWith('chat-') ? 'agent-session' : 'terminal',
    label: id,
    customLabel: null,
    color: null,
    sortOrder,
    createdAt: 0,
    executionHostId: 'local'
  })
  return JSON.stringify({
    ...profile,
    projectGroups: [{ id: 'g', name: 'notes', parentGroupId: null }],
    folderWorkspaces: [
      { id: 'folder-1', projectGroupId: 'g', name: 'notes', folderPath: '/home/dev/notes' }
    ],
    workspaceSession: {
      ...profile.workspaceSession,
      tabsByWorktree: {
        [KEY]: [
          {
            id: 'term-1',
            ptyId: null,
            worktreeId: KEY,
            title: 'Terminal',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 0
          }
        ]
      },
      unifiedTabs: { [KEY]: TABS.map(tab) },
      tabGroups: {
        [KEY]: [{ id: 'group-1', worktreeId: KEY, activeTabId: 'term-1', tabOrder: TABS }]
      },
      tabGroupLayouts: { [KEY]: { type: 'leaf', groupId: 'group-1' } }
    }
  })
}

const cleanups: (() => void)[] = []
afterEach(async () => {
  await closeTrackedTopologyStores()
  cleanups.splice(0).forEach((cleanup) => cleanup())
  vi.restoreAllMocks()
})

const MOVED_FOLDER: WslMovedProject = {
  kind: 'folder',
  id: 'folder-1',
  displayName: 'notes',
  path: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\notes',
  distro: 'Ubuntu'
}

it('saves the close of a kept chat once the host owns the project, and refuses to close a tab the move left', async () => {
  const moving = await seedRecordedWslMove(MOVED_FOLDER, { phase: 'quiesced' })
  const directory = mkdtempSync(join(tmpdir(), 'orca-moved-chat-close-'))
  cleanups.push(moving.cleanup, () => rmSync(directory, { recursive: true, force: true }))
  let store = await openTopologyStore(directory, profileWithMovedFolder())
  const local = (): [typeof LOCAL_EXECUTION_HOST_ID] => [LOCAL_EXECUTION_HOST_ID]
  const savedOrder = () =>
    store.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID).tabGroups?.[KEY]?.map((g) => g.tabOrder)
  const queue = createRuntimeChatTabLayoutQueue({
    store: () => store,
    sessionOf: () => store.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID),
    hostIdOf: () => LOCAL_EXECUTION_HOST_ID,
    hostIdsForTab: local,
    tryHostIdForWorktree: () => LOCAL_EXECUTION_HOST_ID,
    ownerPlacementVisibilityFor: () => undefined,
    apply: (command, run) => applyWindowLayoutCommand(store, local, command, {}, run),
    answerLayoutWrite: async (request) => ({ ...(await request()), frameSeq: 1 })
  })
  const close = (n: number) => ({
    worktreeId: KEY,
    change: { close: `session-${n}`, tabId: `chat-${n}` }
  })
  const closeInWindow = (tabId: string) =>
    applyWindowLayoutCommand(store, local, { type: 'closeTabs', workspace: KEY, tabIds: [tabId] })
  const refused = { ok: false, code: 'wsl_move_in_progress' }

  expect(await closeInWindow('chat-1')).toEqual(refused)
  expect(savedOrder()).toEqual([TABS])

  const seeded = await seedRecordedWslMove(MOVED_FOLDER)
  cleanups.push(seeded.cleanup)
  await queue([close(1)])
  expect(savedOrder()).toEqual([['term-1', 'chat-2', 'chat-3']])

  expect(await closeInWindow('term-1')).toEqual(refused)
  expect(
    isWslMoveLayoutCommandRefused(
      { type: 'closeTabs', workspace: KEY, tabIds: ['chat-2', 'term-1'] },
      store
    )
  ).toBe(true)
  expect(savedOrder()).toEqual([['term-1', 'chat-2', 'chat-3']])

  await queue([close(2), close(3)])
  store = await reopenTopologyStore(store, directory)
  expect(savedOrder()).toEqual([['term-1']])
  expect(
    store.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID).tabsByWorktree[KEY]?.map(({ id }) => id)
  ).toEqual(['term-1'])
})

it('saves the close of a kept chat after the moved folder’s own row is gone', async () => {
  const seeded = await seedRecordedWslMove(MOVED_FOLDER)
  const directory = mkdtempSync(join(tmpdir(), 'orca-moved-chat-close-'))
  cleanups.push(seeded.cleanup, () => rmSync(directory, { recursive: true, force: true }))
  const profile = { ...JSON.parse(profileWithMovedFolder()), folderWorkspaces: [] }
  let store = await openTopologyStore(directory, JSON.stringify(profile))
  const sessions = new RuntimeWorkspaceSessionController({
    getStore: () => store,
    hasRuntimeOwnedPtyCandidate: () => false
  })
  await applyWindowLayoutCommand(
    store,
    (key, tabId) => sessions.getHostIdsForTab(key, tabId ?? ''),
    { type: 'closeTabs', workspace: KEY, tabIds: ['chat-1'] }
  )
  store = await reopenTopologyStore(store, directory)
  expect(
    store.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID).tabGroups?.[KEY]?.map((g) => g.tabOrder)
  ).toEqual([['term-1', 'chat-2', 'chat-3']])
})
