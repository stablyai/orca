import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  projectIdentityOf,
  workspaceIdentityOf,
  type WindowClaim
} from '../../../../shared/window-ownership/window-claims'
import { WSL_MOVE_CUTOVER_PHASES } from '../../../../shared/wsl-move/wsl-move-cutover'
import type { WorkspaceLayout } from '../../../../shared/workspace-layout/workspace-layout-model'
import { WindowOwnershipService } from '../../../runtime/window-ownership/window-ownership'
import { wslMoveCutoverFixture } from '../../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { writeWslMoveCutover } from '../cutover-recovery/wsl-move-cutover-journal'
import { withWslMovedWindowItems, wslMovedWindowItems } from './wsl-move-window-items'

const LOCAL_APP = 'repo-1::\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo-1'
const LEFT_HERE = 'repo-1::C:\\src\\left-here'
const ON_DRIVE = 'repo-1::C:\\src\\on-drive'
const DRIVE_FOLDERS = [
  { letter: 'C', share: '\\\\wsl.localhost\\Ubuntu\\mnt\\c', folder: 'C:\\src\\on-drive' }
]
const HOST = 'runtime:wsl%3AUbuntu'
const HOST_APP = 'repo-1::/home/dev/repo-1'

let userDataPath: string

beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'wsl-move-windows-'))
  writeWslMoveCutover(
    userDataPath,
    wslMoveCutoverFixture('move-1', 'prepared', { driveFolders: DRIVE_FOLDERS })
  )
})
afterEach(() => rmSync(userDataPath, { recursive: true, force: true }))

function commitMove(): void {
  const committed = WSL_MOVE_CUTOVER_PHASES.indexOf('destination-committed')
  for (const phase of WSL_MOVE_CUTOVER_PHASES.slice(1, committed + 1)) {
    writeWslMoveCutover(
      userDataPath,
      wslMoveCutoverFixture('move-1', phase, { driveFolders: DRIVE_FOLDERS })
    )
  }
}

const saved = (windowKey: string, kind: 'workspace' | 'project' | 'tab', claim: WindowClaim) => ({
  windowKey,
  kind,
  payload: {
    v: 1,
    claims: [claim],
    view: {
      activeWorkspace: { hostId: 'local', workspaceKey: LOCAL_APP },
      activeRepoId: 'repo-1'
    }
  }
})

const WINDOWS = [
  saved('win-workspace', 'workspace', {
    kind: 'workspace',
    hostId: 'local',
    workspaceKey: LOCAL_APP
  }),
  saved('win-project', 'project', { kind: 'project', hostId: 'local', repoId: 'repo-1' }),
  saved('win-tab', 'tab', {
    kind: 'group',
    hostId: 'local',
    workspaceKey: LOCAL_APP,
    groupId: 'group-notes'
  }),
  saved('win-drive', 'workspace', { kind: 'workspace', hostId: 'local', workspaceKey: ON_DRIVE }),
  saved('win-left', 'workspace', { kind: 'workspace', hostId: 'local', workspaceKey: LEFT_HERE })
]

const AFTER_MOVE = [
  {
    windowKey: 'win-project',
    claims: [{ kind: 'project', hostId: HOST, repoId: 'repo-1' }]
  },
  {
    windowKey: 'win-workspace',
    claims: [{ kind: 'workspace', hostId: HOST, workspaceKey: HOST_APP }]
  },
  {
    windowKey: 'win-drive',
    claims: [{ kind: 'workspace', hostId: HOST, workspaceKey: 'repo-1::/mnt/c/src/on-drive' }]
  },
  {
    windowKey: 'win-left',
    claims: [{ kind: 'workspace', hostId: 'local', workspaceKey: LEFT_HERE }]
  },
  {
    windowKey: 'win-tab',
    claims: [{ kind: 'group', hostId: HOST, workspaceKey: HOST_APP, groupId: 'group-notes' }]
  }
]

async function openWindows(records: readonly (typeof WINDOWS)[number][]) {
  const layouts = new Map<string, WorkspaceLayout>()
  const setWindowPayload = vi.fn()
  const ownership = new WindowOwnershipService({
    persistence: { setWindowPayload, clearWindowPayload: () => {} },
    layout: {
      publishOwnerChange: () => {},
      readWorkspace: (ws) => layouts.get(ws),
      hasLayoutPartition: () => true
    },
    catalog: {
      getMembershipInput: () => ({ rows: [] }),
      getRestoreCatalogSnapshot: () => ({
        registeredProjects: new Set([projectIdentityOf('local', 'repo-1')]),
        existingFolderWorkspaces: new Set()
      }),
      hasProject: () => true,
      findWorkspaceRow: () => ({ exists: false, isArchived: false }),
      getMainActiveWorkspace: () => null,
      getMainActiveRepoId: () => null
    }
  })
  await ownership.beginRestore(Promise.resolve(records))
  const claims = () =>
    ownership.claimsSnapshot().claims.map((entry) => ({
      windowKey: entry.windowKey,
      claims: entry.claims
    }))
  return { ownership, layouts, setWindowPayload, claims }
}

it('leaves each window what it held, on the new host, and saves it', async () => {
  const { ownership, claims, setWindowPayload } = await openWindows(WINDOWS)
  commitMove()

  ownership.remapItems(wslMovedWindowItems(userDataPath))

  expect(claims()).toEqual(AFTER_MOVE)
  const app = workspaceIdentityOf(HOST, HOST_APP)
  expect(ownership.ownerOf(app)).toBe('win-workspace')
  expect(ownership.groups.ownerOfGroup(app, 'group-notes')).toBe('win-tab')
  expect(ownership.activeWorkspaceOf('win-tab')).toEqual({ hostId: HOST, workspaceKey: HOST_APP })
  expect(setWindowPayload.mock.calls.map(([windowKey]) => windowKey)).toEqual(
    expect.arrayContaining(['win-workspace', 'win-project', 'win-tab'])
  )
})

it('reopens windows saved before the move on its projects', async () => {
  commitMove()
  const { claims } = await openWindows(withWslMovedWindowItems(WINDOWS, userDataPath))
  expect(claims()).toEqual(AFTER_MOVE)
})

it('keeps every window as it is while the move is not committed', async () => {
  expect(withWslMovedWindowItems(WINDOWS, userDataPath)).toEqual(WINDOWS)
})

it('keeps a pulled-out tab until the host lists its workspace, then only while the workspace is there', async () => {
  const { ownership, layouts, claims } = await openWindows([WINDOWS[2]])
  commitMove()
  ownership.remapItems(wslMovedWindowItems(userDataPath))

  ownership.groups.noteLayoutCommitted()
  await ownership.waitForOwnershipSettled()
  expect(claims()).toHaveLength(1)

  const app = workspaceIdentityOf(HOST, HOST_APP)
  layouts.set(app, {
    worktreeId: HOST_APP,
    tabs: [],
    groups: [{ id: 'group-notes', worktreeId: HOST_APP, activeTabId: null, tabOrder: [] }]
  })
  ownership.groups.noteLayoutCommitted()
  await ownership.waitForOwnershipSettled()
  expect(claims()).toHaveLength(1)

  layouts.delete(app)
  ownership.groups.noteLayoutCommitted()
  await ownership.waitForOwnershipSettled()
  expect(claims()).toEqual([])
})
