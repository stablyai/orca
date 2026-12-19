// A moved folder's chats survive removing its retained row, as a moved repo's do.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { seedRecordedWslMove } from '../__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import { WSL_MOVER_DISTRO } from '../__fixtures__/wsl-mover/wsl-mover-profile-rows'
import {
  loadWslMovedChatRecord,
  WSL_MOVED_CHAT_RECORD_FILE
} from '../moving-wsl-projects/desktop-state/wsl-moved-chat-record'
import { loadWslMoveFence } from '../moving-wsl-projects/quiescence/wsl-move-scope-guard'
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

async function loadRecord(contents: string): Promise<void> {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const dir = mkdtempSync(join(tmpdir(), 'orca-moved-folder-record-'))
  cleanups.push(() => {
    rememberWslMovedChatRecord([])
    rmSync(dir, { recursive: true, force: true })
  })
  writeFileSync(join(dir, WSL_MOVED_CHAT_RECORD_FILE), contents)
  await loadWslMovedChatRecord(dir)
}

it("removing a moved folder's row keeps its chats while the journal is unreadable", async () => {
  await seedMovedFolderWithUnreadableJournal()

  expectKept(removeFolder(WSL_PATH))
})

it("deleting a moved folder's group keeps its chats while the journal is unreadable", async () => {
  await seedMovedFolderWithUnreadableJournal()

  expectKept(deleteFolderGroup(WSL_PATH))
})

it("keeps a WSL folder's chats while the moved-chat record is unreadable", async () => {
  await loadRecord('{')

  expectKept(removeFolder(WSL_PATH))
})

describe.each([
  ['readable', JSON.stringify({ version: 1, projects: [] })],
  ['unreadable', '{']
])('with the moved-chat record %s', (_label, record) => {
  it("fully cleans an ordinary folder's state", async () => {
    await loadRecord(record)

    expectCleaned(removeFolder('/home/dev/notes'))
  })
})
