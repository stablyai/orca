// A moved folder's chats survive removing its retained row, as a moved repo's do.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { seedRecordedWslMove } from '../__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import { seedWslMoveCutover } from '../__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { wslMoveCutoverFixture } from '../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { WSL_MOVER_DISTRO } from '../__fixtures__/wsl-mover/wsl-mover-profile-rows'
import {
  loadWslMovedChatRecord,
  WSL_MOVED_CHAT_RECORD_FILE
} from '../moving-wsl-projects/desktop-state/wsl-moved-chat-record'
import {
  loadWslMoveFence,
  WslMoveProjectFencedError
} from '../moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { rememberWslMovedChatRecord } from '../moving-wsl-projects/desktop-state/wsl-moved-chat-record-lookup'
import { emptyTerminalSessionProfile } from '../terminal-topology/testing/terminal-topology-profile-fixture'
import { ProjectGroupPersistenceOperations } from '../tracking-repos/project-group-operations'
import { FolderWorkspacePersistenceOperations } from './folder-workspace-operations'

const HOST = 'runtime:wsl-ubuntu'
const WSL_PATH = `\\\\wsl.localhost\\${WSL_MOVER_DISTRO}\\home\\dev\\notes`
const KEY = 'folder:folder-1'

function sessionWithChat(): WorkspaceSessionState {
  const base = JSON.parse(emptyTerminalSessionProfile()).workspaceSession
  const chat = {
    id: 'chat-1',
    entityId: 'session-1',
    groupId: 'group-1',
    worktreeId: KEY,
    contentType: 'agent-session',
    label: 'Chat',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
  return { ...base, unifiedTabs: { [KEY]: [chat] } }
}

type Removal = { state: PersistedState; lineageRemoved: string[] }

function folderState(folderPath: string): PersistedState {
  return {
    ...JSON.parse(emptyTerminalSessionProfile()),
    projectGroups: [{ id: 'group-1', name: 'notes', parentGroupId: null }],
    folderWorkspaces: [{ id: 'folder-1', projectGroupId: 'group-1', name: 'notes', folderPath }],
    workspaceSession: sessionWithChat(),
    workspaceSessionsByHostId: { [HOST]: sessionWithChat() }
  }
}

function removeFolder(folderPath: string): Removal {
  const state = folderState(folderPath)
  const lineageRemoved: string[] = []
  const operations = new FolderWorkspacePersistenceOperations({
    state,
    scheduleSave: () => {},
    removeWorkspaceLineageForRemovedFolder: (id) => lineageRemoved.push(id),
    pruneMobileClientTabSelections: () => {},
    hydrateRepo: (repo) => repo
  })
  expect(operations.removeFolderWorkspace('folder-1')).toBe(true)
  return { state, lineageRemoved }
}

function deleteFolderGroup(folderPath: string): Removal {
  const state = folderState(folderPath)
  const lineageRemoved: string[] = []
  const operations = new ProjectGroupPersistenceOperations({
    state,
    scheduleSave: () => {},
    removeWorkspaceLineageForRemovedFolder: (id) => lineageRemoved.push(id),
    pruneMobileClientTabSelections: () => {}
  })
  expect(operations.deleteProjectGroup('group-1')).toBe(true)
  return { state, lineageRemoved }
}

function expectKept({ state, lineageRemoved }: Removal): void {
  expect(state.folderWorkspaces).toEqual([])
  expect(state.workspaceSession.unifiedTabs?.[KEY]).toHaveLength(1)
  expect(state.workspaceSessionsByHostId?.[HOST]?.unifiedTabs?.[KEY]).toHaveLength(1)
  expect(lineageRemoved).toEqual([])
}

function expectCleaned({ state, lineageRemoved }: Removal): void {
  expect(state.folderWorkspaces).toEqual([])
  expect(state.workspaceSession.unifiedTabs?.[KEY]).toBeUndefined()
  expect(state.workspaceSessionsByHostId?.[HOST]?.unifiedTabs?.[KEY]).toBeUndefined()
  expect(lineageRemoved).toEqual(['folder-1'])
}

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
  vi.restoreAllMocks()
})

async function seedMovedFolderWithUnreadableJournal(): Promise<void> {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const seeded = await seedRecordedWslMove({
    kind: 'folder',
    id: 'folder-1',
    displayName: 'notes',
    path: WSL_PATH,
    distro: WSL_MOVER_DISTRO
  })
  cleanups.push(seeded.cleanup)
  writeFileSync(join(seeded.userDataPath, 'orcad-migration-cutovers-wsl', 'corrupt.json'), '{')
  loadWslMoveFence(seeded.userDataPath)
}

/** Loads `record` as the moved-chat record and a journal that is empty or unreadable. */
async function loadRecordAndJournal(record: string, journal: 'readable' | 'unreadable') {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const dir = mkdtempSync(join(tmpdir(), 'orca-moved-folder-record-'))
  cleanups.push(() => {
    rememberWslMovedChatRecord([])
    loadWslMoveFence(mkdtempSync(join(dir, 'empty-')))
    rmSync(dir, { recursive: true, force: true })
  })
  if (journal === 'unreadable') {
    mkdirSync(join(dir, 'orcad-migration-cutovers-wsl'))
    writeFileSync(join(dir, 'orcad-migration-cutovers-wsl', 'corrupt.json'), '{')
  }
  loadWslMoveFence(dir)
  writeFileSync(join(dir, WSL_MOVED_CHAT_RECORD_FILE), record)
  await loadWslMovedChatRecord(dir)
}

const READABLE_RECORD = JSON.stringify({ version: 1, projects: [] })

it("removing a moved folder's row keeps its chats while the journal is unreadable", async () => {
  await seedMovedFolderWithUnreadableJournal()

  expectKept(removeFolder(WSL_PATH))
})

it("deleting a moved folder's group keeps its chats while the journal is unreadable", async () => {
  await seedMovedFolderWithUnreadableJournal()

  expectKept(deleteFolderGroup(WSL_PATH))
})

it("keeps a WSL folder's chats while neither the record nor the journal is readable", async () => {
  await loadRecordAndJournal('{', 'unreadable')

  expectKept(removeFolder(WSL_PATH))
})

it('keeps a WSL folder missing from a readable record while the journal is unreadable', async () => {
  await loadRecordAndJournal(READABLE_RECORD, 'unreadable')

  expectKept(deleteFolderGroup(WSL_PATH))
})

it("refuses to delete a mid-move folder's group, leaving its row and chats", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-mid-move-folder-'))
  cleanups.push(() => {
    loadWslMoveFence(mkdtempSync(join(dir, 'empty-')))
    rmSync(dir, { recursive: true, force: true })
  })
  seedWslMoveCutover(
    dir,
    wslMoveCutoverFixture('move-1', 'source-fenced', {}, { folderWorkspaceIds: ['folder-1'] })
  )
  loadWslMoveFence(dir)
  const state = folderState(WSL_PATH)
  const operations = new ProjectGroupPersistenceOperations({
    state,
    scheduleSave: () => {},
    removeWorkspaceLineageForRemovedFolder: () => {},
    pruneMobileClientTabSelections: () => {}
  })

  expect(() => operations.deleteProjectGroup('group-1')).toThrow(WslMoveProjectFencedError)
  expect(state.projectGroups).toHaveLength(1)
  expect(state.folderWorkspaces).toHaveLength(1)
  expect(state.workspaceSession.unifiedTabs?.[KEY]).toHaveLength(1)
})

it("deleting a moved project folder's group keeps its chats under its folder key", async () => {
  const seeded = await seedRecordedWslMove({
    kind: 'folder',
    id: 'folder-1',
    displayName: 'notes',
    path: WSL_PATH,
    distro: WSL_MOVER_DISTRO
  })
  cleanups.push(seeded.cleanup)
  const base = folderState(WSL_PATH)
  const state: PersistedState = {
    ...base,
    repos: [
      {
        id: 'anchor',
        path: '/home/dev/anchor',
        displayName: 'anchor',
        badgeColor: '#000',
        addedAt: 0
      }
    ],
    projectHostSetups: [
      {
        id: 'setup-1',
        projectId: 'project-1',
        repoId: 'anchor',
        hostId: 'local',
        path: '/home/dev/anchor',
        displayName: 'anchor',
        setupState: 'ready',
        setupMethod: 'legacy-repo',
        createdAt: 0,
        updatedAt: 0
      }
    ],
    folderWorkspaces: base.folderWorkspaces?.map((folder) => ({
      ...folder,
      projectId: 'project-1'
    }))
  }
  const operations = new ProjectGroupPersistenceOperations({
    state,
    scheduleSave: () => {},
    removeWorkspaceLineageForRemovedFolder: () => {},
    pruneMobileClientTabSelections: () => {}
  })

  const metaBefore = Object.keys(state.worktreeMeta)

  expect(operations.deleteProjectGroup('group-1')).toBe(true)
  expect(state.workspaceSession.unifiedTabs?.[KEY]).toHaveLength(1)
  expect(Object.keys(state.worktreeMeta)).toEqual(metaBefore)
})

it('cleans a never-moved WSL folder when only the record is unreadable', async () => {
  await loadRecordAndJournal('{', 'readable')

  expectCleaned(removeFolder(WSL_PATH))
})

describe.each([
  ['readable', READABLE_RECORD, 'readable'],
  ['unreadable', '{', 'unreadable']
] as const)('with the record and journal %s', (_label, record, journal) => {
  it("fully cleans an ordinary folder's state", async () => {
    await loadRecordAndJournal(record, journal)

    expectCleaned(removeFolder('/home/dev/notes'))
  })
})
