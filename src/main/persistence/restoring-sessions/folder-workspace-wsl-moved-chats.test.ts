// A moved folder's chats survive removing its retained row, as a moved repo's do.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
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
import { FolderWorkspacePersistenceOperations } from './folder-workspace-operations'

const HOST = 'runtime:wsl-ubuntu'
const FOLDER_PATH = `\\\\wsl.localhost\\${WSL_MOVER_DISTRO}\\home\\dev\\notes`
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

function removeRetainedRow(): PersistedState {
  const state: PersistedState = {
    ...JSON.parse(emptyTerminalSessionProfile()),
    folderWorkspaces: [
      { id: 'folder-1', projectGroupId: 'group-1', name: 'notes', folderPath: FOLDER_PATH }
    ],
    workspaceSession: sessionWithChat(),
    workspaceSessionsByHostId: { [HOST]: sessionWithChat() }
  }
  const operations = new FolderWorkspacePersistenceOperations({
    state,
    scheduleSave: () => {},
    removeWorkspaceLineageForRemovedFolder: () => {},
    pruneMobileClientTabSelections: () => {},
    hydrateRepo: (repo) => repo
  })
  expect(operations.removeFolderWorkspace('folder-1')).toBe(true)
  return state
}

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
  vi.restoreAllMocks()
})

it("removing a moved folder's row keeps its local chats and the host's tabs while the journal is unreadable", async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const seeded = await seedRecordedWslMove({
    kind: 'folder',
    id: 'folder-1',
    displayName: 'notes',
    path: FOLDER_PATH,
    distro: WSL_MOVER_DISTRO
  })
  cleanups.push(seeded.cleanup)
  writeFileSync(join(seeded.userDataPath, 'orcad-migration-cutovers-wsl', 'corrupt.json'), '{')
  loadWslMoveFence(seeded.userDataPath)

  const state = removeRetainedRow()

  expect(state.folderWorkspaces).toEqual([])
  expect(state.workspaceSession.unifiedTabs?.[KEY]).toHaveLength(1)
  expect(state.workspaceSessionsByHostId?.[HOST]?.unifiedTabs?.[KEY]).toHaveLength(1)
})

it("keeps a local folder's chats while the moved-chat record is unreadable", async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const dir = mkdtempSync(join(tmpdir(), 'orca-unreadable-moved-folder-'))
  cleanups.push(() => {
    rememberWslMovedChatRecord([])
    rmSync(dir, { recursive: true, force: true })
  })
  writeFileSync(join(dir, WSL_MOVED_CHAT_RECORD_FILE), '{')
  await loadWslMovedChatRecord(dir)

  const state = removeRetainedRow()

  expect(state.workspaceSession.unifiedTabs?.[KEY]).toHaveLength(1)
})
