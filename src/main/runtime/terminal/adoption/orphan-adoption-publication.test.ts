import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: false
}))

import { OrcaRuntimeService } from '../../orca-runtime'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  partialRuntimeStore,
  storeFolderWorkspace
} from '../../construction/test-context/runtime-store-partial-fixture'
import { withDurableRuntimeStore } from '../../construction/test-context/runtime-durable-store-fixture'

const WORKSPACE = 'folder:ws'
const TAB = 'tab-1'
const LEAF = '11111111-1111-4111-8111-111111111111'
const PTY = 'pty-live'
const HANDLE = 'term_live'
const INCARNATION = '22222222-2222-4222-8222-222222222222'

let folder: string
afterEach(() => rmSync(folder, { recursive: true, force: true }))

it('lists a saved pane whose live terminal no publisher shows once a client adopts it', async () => {
  folder = mkdtempSync(join(tmpdir(), 'orca-orphan-adoption-'))
  const session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: {
      [WORKSPACE]: [
        {
          id: TAB,
          ptyId: PTY,
          worktreeId: WORKSPACE,
          title: 'Terminal',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    },
    terminalLayoutsByTabId: {
      [TAB]: {
        root: { type: 'leaf', leafId: LEAF },
        activeLeafId: LEAF,
        expandedLeafId: null,
        ptyIdsByLeafId: { [LEAF]: PTY }
      }
    },
    terminalPtyIncarnationsByPaneKey: { [`${TAB}:${LEAF}`]: INCARNATION }
  }
  const workspace = storeFolderWorkspace({ id: 'ws', projectGroupId: 'group', folderPath: folder })
  const runtime = new OrcaRuntimeService(
    withDurableRuntimeStore(
      partialRuntimeStore({
        getFolderWorkspaces: () => [workspace],
        getFolderWorkspace: () => workspace,
        getWorkspaceSession: () => session,
        setWorkspaceSession: () => {},
        flushOrThrow: () => {}
      })
    )
  )
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    listProcesses: async () => [
      { id: PTY, incarnationId: INCARNATION, terminalHandle: HANDLE, cwd: folder, title: '' }
    ]
  })
  runtime.registerPty(PTY, WORKSPACE, null, {
    tabId: TAB,
    leafId: LEAF,
    incarnationId: INCARNATION,
    terminalHandle: HANDLE
  })
  // The host restarted: its published tabs for the workspace no longer list the client-owned pane.
  runtime.storeMobileSessionSnapshot(WORKSPACE, {
    worktree: WORKSPACE,
    publicationEpoch: 'renderer:window',
    snapshotVersion: 1,
    activeGroupId: null,
    activeTabId: 'notes',
    activeTabType: 'markdown',
    tabGroups: [],
    tabs: [
      {
        type: 'markdown',
        id: 'notes',
        title: 'notes.md',
        filePath: join(folder, 'notes.md'),
        relativePath: 'notes.md',
        language: 'markdown',
        mode: 'edit',
        isDirty: false,
        isActive: true,
        sourceFileId: 'notes',
        sourceFilePath: join(folder, 'notes.md'),
        sourceRelativePath: 'notes.md',
        documentVersion: '1'
      }
    ]
  })

  const result = await runtime.adoptTerminalOrphans({
    worktree: `id:${WORKSPACE}`,
    expectedTopologyRevision: 0,
    claims: [{ terminal: HANDLE, ptyId: PTY, incarnationId: INCARNATION, tabId: TAB, leafId: LEAF }]
  })

  expect(result.adopted).toBe(false)
  expect(
    result.snapshot.tabs.flatMap((tab) =>
      tab.type === 'terminal' ? [[tab.parentTabId, tab.leafId, tab.status]] : []
    )
  ).toEqual([[TAB, LEAF, 'ready']])
})
