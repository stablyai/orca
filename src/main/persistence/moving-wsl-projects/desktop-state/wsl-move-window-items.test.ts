import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  projectIdentityOf,
  workspaceIdentityOf,
  type WindowClaim,
  type WindowWorkspaceRef
} from '../../../../shared/window-ownership/window-claims'
import {
  WSL_MOVE_CUTOVER_PHASES,
  type WslMoveCutoverPhase
} from '../../../../shared/wsl-move/wsl-move-cutover'
import type { WorkspaceLayout } from '../../../../shared/workspace-layout/workspace-layout-model'
import type { Worktree } from '../../../../shared/worktree/types'
import { WindowOwnershipService } from '../../../runtime/window-ownership/window-ownership'
import { createNoopWindowOwnershipPorts } from '../../../runtime/window-ownership/window-ownership-validation'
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
  recordMove(['prepared'])
})
afterEach(() => rmSync(userDataPath, { recursive: true, force: true }))

function recordMove(phases: readonly WslMoveCutoverPhase[]): void {
  for (const phase of phases) {
    writeWslMoveCutover(
      userDataPath,
      wslMoveCutoverFixture(
        'move-1',
        phase,
        { driveFolders: DRIVE_FOLDERS },
        { folderWorkspaceIds: ['notes'] }
      )
    )
  }
}

function commitMove(): void {
  const committed = WSL_MOVE_CUTOVER_PHASES.indexOf('destination-committed')
  recordMove(WSL_MOVE_CUTOVER_PHASES.slice(1, committed + 1))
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

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ownership reads only a row's ids and lineage.
const APP_ROW = { id: LOCAL_APP, repoId: 'repo-1', hostId: 'local' } as Worktree

async function openWindows(records: readonly (typeof WINDOWS)[number][]) {
  const layouts = new Map<string, WorkspaceLayout>()
  const setWindowPayload = vi.fn()
  const serverWorkspaces: WindowWorkspaceRef[] = []
  const ownership = new WindowOwnershipService({
    windows: {
      ...createNoopWindowOwnershipPorts().windows,
      isLive: () => true,
      isReady: () => true
    },
    persistence: { setWindowPayload, clearWindowPayload: () => {} },
    layout: {
      publishOwnerChange: () => {},
      readWorkspace: (ws) => layouts.get(ws),
      hasLayoutPartition: () => true
    },
    catalog: {
      getMembershipInput: () => ({
        rows: [APP_ROW],
        listServerWorkspaces: () => serverWorkspaces
      }),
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
  return { ownership, layouts, setWindowPayload, claims, serverWorkspaces }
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
    groups: [{ id: 'group-notes', tabOrder: [] }]
  })
  ownership.groups.noteLayoutCommitted()
  await ownership.waitForOwnershipSettled()
  expect(claims()).toHaveLength(1)

  layouts.delete(app)
  ownership.groups.noteLayoutCommitted()
  await ownership.waitForOwnershipSettled()
  expect(claims()).toEqual([])
})

it.each([
  ['the older window first', false],
  ['the newer window first', true]
])('keeps a workspace with the window that has it on the host, %s', async (_order, newerFirst) => {
  const older = WINDOWS[0]
  const onHost = { hostId: HOST, workspaceKey: HOST_APP } as const
  const newer = {
    ...saved('win-on-host', 'workspace', { kind: 'workspace', ...onHost }),
    payload: {
      v: 1,
      claims: [{ kind: 'workspace', ...onHost } as const],
      view: { activeWorkspace: onHost, activeRepoId: 'repo-1' }
    }
  }
  const windows = newerFirst ? [newer, older] : [older, newer]
  const kept = expect.arrayContaining([
    { windowKey: 'win-on-host', claims: [{ kind: 'workspace', ...onHost }] },
    { windowKey: 'win-workspace', claims: older.payload.claims }
  ])

  const running = await openWindows(windows)
  commitMove()
  running.ownership.remapItems(wslMovedWindowItems(userDataPath))
  const restarted = await openWindows(withWslMovedWindowItems(windows, userDataPath))

  for (const { ownership, claims } of [running, restarted]) {
    expect(claims()).toEqual(kept)
    expect(ownership.ownerOf(workspaceIdentityOf(HOST, HOST_APP))).toBe('win-on-host')
    expect(ownership.ownerOf(workspaceIdentityOf('local', LOCAL_APP))).toBe('win-workspace')
    expect(ownership.activeWorkspaceOf('win-workspace')).toEqual({
      hostId: 'local',
      workspaceKey: LOCAL_APP
    })
  }
})

it("leaves a workspace with its window when another window's whole project moves to the host", async () => {
  const onHost = saved('win-on-host', 'workspace', {
    kind: 'workspace',
    hostId: HOST,
    workspaceKey: HOST_APP
  })
  const { ownership } = await openWindows([WINDOWS[1], onHost])
  expect(ownership.ownerOf(workspaceIdentityOf('local', LOCAL_APP))).toBe('win-project')
  commitMove()

  ownership.remapItems(wslMovedWindowItems(userDataPath))

  expect(ownership.ownerOf(workspaceIdentityOf(HOST, HOST_APP))).toBe('win-on-host')
})

it.each([
  ['the older window first', false],
  ['the project window first', true]
])(
  'keeps a workspace with the window that has its project on the host, %s',
  async (_order, last) => {
    const project = saved('win-on-host', 'project', {
      kind: 'project',
      hostId: HOST,
      repoId: 'repo-1'
    })
    const older = [WINDOWS[0], WINDOWS[2]]
    const windows = last ? [project, ...older] : [...older, project]

    const running = await openWindows(windows)
    commitMove()
    running.ownership.remapItems(wslMovedWindowItems(userDataPath))
    const restarted = await openWindows(withWslMovedWindowItems(windows, userDataPath))

    for (const { ownership, claims, serverWorkspaces } of [running, restarted]) {
      expect(claims()).toEqual(
        expect.arrayContaining(
          windows.map(({ windowKey, payload }) => ({ windowKey, claims: payload.claims }))
        )
      )
      serverWorkspaces.push({ hostId: HOST, workspaceKey: HOST_APP })
      await ownership.reconcileMembershipNow()
      const app = workspaceIdentityOf(HOST, HOST_APP)
      expect(ownership.ownerOf(app)).toBe('win-on-host')
      expect(ownership.groups.ownerOfGroup(app, 'group-notes')).toBe('win-on-host')
    }
  }
)

it('keeps a whole project in its window before and after the host lists it, also after a restart', async () => {
  const project = [WINDOWS[1]]
  const running = await openWindows(project)
  const app = workspaceIdentityOf(HOST, HOST_APP)
  commitMove()
  running.ownership.remapItems(wslMovedWindowItems(userDataPath))
  await running.ownership.reconcileMembershipNow()
  expect(running.ownership.ownerOf(app)).toBe('win-project')

  const restarted = await openWindows(withWslMovedWindowItems(project, userDataPath))
  for (const { ownership, serverWorkspaces } of [running, restarted]) {
    serverWorkspaces.push(
      { hostId: HOST, workspaceKey: HOST_APP },
      { hostId: HOST, workspaceKey: 'repo-2::/home/dev/repo-2' }
    )
    await ownership.reconcileMembershipNow()
    expect(ownership.ownerOf(app)).toBe('win-project')
    expect(ownership.ownerOf(workspaceIdentityOf(HOST, 'repo-2::/home/dev/repo-2'))).toBe('main')
  }
})

it('reopens a pulled-out tab whose workspace the host lists late', async () => {
  commitMove()
  const { ownership, claims } = await openWindows(
    withWslMovedWindowItems([WINDOWS[2]], userDataPath)
  )
  ownership.groups.noteLayoutCommitted()
  await ownership.waitForOwnershipSettled()
  expect(claims()).toHaveLength(1)
})

it('moves the tabs another window does not have, and closes the window of one it does', async () => {
  const group = (windowKey: string, hostId: typeof HOST | 'local', groupId: string) =>
    saved(windowKey, 'tab', {
      kind: 'group',
      hostId,
      workspaceKey: hostId === HOST ? HOST_APP : LOCAL_APP,
      groupId
    })
  const { ownership, layouts, claims } = await openWindows([
    group('win-old-tab', 'local', 'group-notes'),
    group('win-moving-tab', 'local', 'group-chat'),
    group('win-tab', HOST, 'group-notes')
  ])
  commitMove()
  ownership.remapItems(wslMovedWindowItems(userDataPath))

  const app = workspaceIdentityOf(HOST, HOST_APP)
  expect(ownership.groups.ownerOfGroup(app, 'group-notes')).toBe('win-tab')
  expect(ownership.groups.ownerOfGroup(app, 'group-chat')).toBe('win-moving-tab')

  layouts.set(app, {
    worktreeId: HOST_APP,
    tabs: [],
    groups: ['group-notes', 'group-chat'].map((id) => ({ id, tabOrder: [] }))
  })
  ownership.groups.noteLayoutCommitted()
  await ownership.waitForOwnershipSettled()
  expect(claims().map(({ windowKey }) => windowKey)).toEqual(['win-moving-tab', 'win-tab'])
})

it('takes a folder workspace of the move to its host, and nothing another host has', () => {
  commitMove()
  const { workspace } = wslMovedWindowItems(userDataPath)

  expect(workspace({ hostId: 'local', workspaceKey: 'folder:notes' })).toEqual({
    hostId: HOST,
    workspaceKey: 'folder:notes'
  })
  for (const stays of [
    { hostId: 'local', workspaceKey: 'folder:other' },
    { hostId: 'ssh:box', workspaceKey: LOCAL_APP }
  ] as const) {
    expect(workspace(stays)).toBe(stays)
  }
})
