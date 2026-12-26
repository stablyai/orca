// A window that already settled on the host reads its unsaved edits from the desktop overlay only.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { pureClientDraftTabKey } from '../../../../shared/workspace-session/pure-client-desktop-overlay'
import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '../../../../shared/workspace-session/workspace-session-state-types'
import type { WslMoveCutover } from '../../../../shared/wsl-move/wsl-move-cutover'
import type { PublishedWorkspaceLayout } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME } from '../../../runtime/workspace-layout/remote-server-desktop-overlay-store'
import { RemoteServerPureClientPartitions } from '../../../runtime/workspace-layout/remote-server-pure-client-partitions'
import { wslMoveCutoverFixture } from '../../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { writeWslMoveCutover } from '../cutover-recovery/wsl-move-cutover-journal'
import { seedWslMoveCutover } from '../../__fixtures__/wsl-mover/wsl-move-journal-seeding'
import {
  keepWslMoveUnsavedEdits,
  readKeptWslMoveUnsavedEdits,
  wslMoveUnsavedEdits
} from './wsl-move-unsaved-edits'
import { withWslMoveSeededViewState } from './wsl-move-seeded-view-state'

const ENV = 'wsl:Ubuntu'
const HOST = toRuntimeExecutionHostId(ENV)
const UNC = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\app'
const LOCAL_ID = `app::${UNC}`
const HOST_ID = 'app::/home/dev/app'
const HOST_FILE = '/home/dev/app/a.txt'
const TAB_KEY = pureClientDraftTabKey(HOST_ID, HOST_FILE)

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an empty workspace; the edits need no tab.
const hostWorkspace = {
  worktreeId: HOST_ID,
  groups: [],
  tabs: [],
  editorFiles: [],
  browserTabs: []
} as unknown as PublishedWorkspaceLayout

let profileDir: string
let committed: Set<string>
let putBack: Set<string>
/** The local session as it is now: typing goes on after the edits were kept. */
let localFiles: PersistedOpenFile[]
/** The host's saved session: windows save their edits there until the first settle. */
let savedOnHost: WorkspaceSessionState
let reloadPending: boolean
let open: RemoteServerPureClientPartitions[]

const draft = (dirtyDraftContent: string, filePath = `${UNC}\\a.txt`): PersistedOpenFile => ({
  filePath,
  relativePath: 'a.txt',
  worktreeId: LOCAL_ID,
  language: 'plaintext',
  dirtyDraftContent
})

const localSession = () => ({
  ...getDefaultWorkspaceSession(),
  openFilesByWorktree: { [LOCAL_ID]: localFiles }
})

const scope = {
  isShownWorktree: () => true,
  inScope: (id: string) => id.startsWith('app::'),
  worktreeId: () => HOST_ID,
  path: (path: string) => `/home/dev/app/${path.split('\\').at(-1)}`,
  destinationEnvironmentId: ENV
}

async function launch(hasSettled = true): Promise<RemoteServerPureClientPartitions> {
  const partitions = new RemoteServerPureClientPartitions()
  partitions.initialize(profileDir, {
    getLiveWindowKeys: () => ['main'],
    readStoredSession: () => savedOnHost,
    readMovedDrafts: (id) =>
      putBack.has(id)
        ? 'put-back'
        : committed.has(id)
          ? wslMoveUnsavedEdits(localSession(), scope, true)
          : null,
    isMoveReloadPending: () => reloadPending
  })
  open.push(partitions)
  await partitions.ready()
  partitions.onPureClientActivated(ENV)
  if (hasSettled) {
    partitions.setHandoverSettled(ENV, true, {}, getDefaultWorkspaceSession(), 'main')
  }
  return partitions
}

function keepEdits(
  partitions: RemoteServerPureClientPartitions,
  migrationId: string,
  files: PersistedOpenFile[],
  repoId = 'app',
  rewrittenStores: string[] = []
): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the scope and paths read only these.
  const cutover = {
    migrationId,
    destinationEnvironmentId: ENV,
    rewrittenStores,
    manifest: {
      source: { distro: 'Ubuntu', scopeRepoIds: [repoId], scopeFolderWorkspaceIds: [] },
      payload: {
        repositories: [{ id: repoId, path: `/home/dev/${repoId}` }],
        worktrees: [],
        folderWorkspaces: [],
        projectGroups: []
      }
    }
  } as unknown as WslMoveCutover
  localFiles = files
  keepWslMoveUnsavedEdits(
    { getWorkspaceSession: localSession },
    partitions.overlay,
    profileDir,
    cutover
  )
}

function commit(partitions: RemoteServerPureClientPartitions, migrationId: string): void {
  committed.add(migrationId)
  partitions.setHandoverSettled(ENV, true, { [HOST_ID]: hostWorkspace }, null, 'main')
}

/** What the window reads: each file's text and the further ones stranded on it. */
const read = (partitions: RemoteServerPureClientPartitions): unknown =>
  (partitions.readLastSeenSession(HOST)?.openFilesByWorktree?.[HOST_ID] ?? []).map((file) => [
    file.filePath,
    file.dirtyDraftContent,
    ...(file.strandedDrafts ?? []).map((text) => text.dirtyDraftContent)
  ])

/** Whether the window can tell that a file's text came with a move. */
const marks = (partitions: RemoteServerPureClientPartitions): unknown =>
  (partitions.readLastSeenSession(HOST)?.openFilesByWorktree?.[HOST_ID] ?? []).map(
    (file) => file.fromProjectMove
  )

beforeEach(() => {
  profileDir = mkdtempSync(join(tmpdir(), 'wsl-move-edits-'))
  committed = new Set()
  putBack = new Set()
  localFiles = []
  savedOnHost = getDefaultWorkspaceSession()
  reloadPending = false
  open = []
})

afterEach(() => {
  open.forEach((partitions) => partitions.dispose())
  rmSync(profileDir, { recursive: true, force: true })
})

it('shows every unsaved text of a moved file once the move committed, also after a crash', async () => {
  const before = await launch()
  keepEdits(before, 'move-1', [draft('one'), draft('two')])
  // Killed right after the write: the next launch reads only the disk.
  const after = await launch()
  expect(read(after)).toEqual([])
  commit(after, 'move-1')
  expect(read(after)).toEqual([[HOST_FILE, 'one', 'two']])
  expect(marks(after)).toEqual([true])
})

it('takes up text typed after the edits were kept, and keeps one no window lists any more', async () => {
  const partitions = await launch()
  keepEdits(partitions, 'move-1', [draft('one'), draft('unlisted', `${UNC}\\b.txt`)])
  localFiles = [draft('typed on')]
  commit(partitions, 'move-1')
  expect(read(partitions)).toEqual([
    [HOST_FILE, 'typed on'],
    ['/home/dev/app/b.txt', 'unlisted']
  ])
})

it('keeps the edits from the page that is about to reload, then lets the user discard them', async () => {
  const partitions = await launch()
  keepEdits(partitions, 'move-1', [draft('one')])
  commit(partitions, 'move-1')
  reloadPending = true
  read(partitions)
  partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsRemove: [TAB_KEY] })
  expect(read(partitions)).toEqual([[HOST_FILE, 'one']])

  reloadPending = false
  partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsRemove: [TAB_KEY] })
  expect(read(partitions)).toEqual([])
})

it('strands a moved edit on the one the window already holds there', async () => {
  const partitions = await launch()
  keepEdits(partitions, 'move-1', [draft('moved')])
  commit(partitions, 'move-1')
  const held = { ...draft('on host', HOST_FILE), worktreeId: HOST_ID, runtimeEnvironmentId: ENV }
  reloadPending = true
  partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsSet: { [TAB_KEY]: held } })
  expect(read(partitions)).toEqual([[HOST_FILE, 'on host', 'moved']])
})

it('keeps a newer text whose tab goes to another window while the moved one still waits', async () => {
  const partitions = await launch()
  keepEdits(partitions, 'move-1', [draft('moved')])
  commit(partitions, 'move-1')
  reloadPending = true
  expect(read(partitions)).toEqual([[HOST_FILE, 'moved']])
  const newer = { ...draft('newer', HOST_FILE), worktreeId: HOST_ID }
  partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsSet: { [TAB_KEY]: newer } })
  partitions.applyDesktopOverlayPatch(
    ENV,
    'main',
    { draftsRemove: [TAB_KEY] },
    { draft: () => true }
  )
  expect(read(partitions)).toEqual([[HOST_FILE, 'newer', 'moved']])
})

it("keeps an earlier move's edits that no window has read when another project moves", async () => {
  const partitions = await launch()
  keepEdits(partitions, 'move-1', [draft('first')])
  committed.add('move-1')
  keepEdits(partitions, 'move-2', [], 'other')
  expect(read(partitions)).toEqual([[HOST_FILE, 'first']])
})

it('keeps the newest text, and every file, when the edits are kept again before a late rewrite', async () => {
  const partitions = await launch()
  keepEdits(partitions, 'move-1', [draft('one'), draft('unlisted', `${UNC}\\b.txt`)])
  keepEdits(partitions, 'move-1', [draft('one and more')])
  localFiles = []
  commit(partitions, 'move-1')
  expect(read(partitions)).toEqual([
    [HOST_FILE, 'one and more'],
    ['/home/dev/app/b.txt', 'unlisted']
  ])
})

it('drops an edit whose file was saved to disk before the edits were handed over', async () => {
  const partitions = await launch()
  keepEdits(partitions, 'move-1', [draft('one')])
  const { dirtyDraftContent: _saved, ...clean } = draft('one')
  localFiles = [clean]
  commit(partitions, 'move-1')
  expect(read(partitions)).toEqual([])
})

/** A move to a host no window settled on: the seed put the edit in the host's saved session too. */
async function moveBeforeFirstSettle(): Promise<RemoteServerPureClientPartitions> {
  const partitions = await launch(false)
  keepEdits(partitions, 'move-1', [draft('v1')])
  committed.add('move-1')
  saveBeforeSettle([draft('v1', HOST_FILE)])
  expect(read(partitions)).toEqual([[HOST_FILE, 'v1']])
  return partitions
}

function saveBeforeSettle(files: PersistedOpenFile[]): void {
  savedOnHost = {
    ...getDefaultWorkspaceSession(),
    unifiedTabs: { [HOST_ID]: [] },
    openFilesByWorktree: {
      [HOST_ID]: files.map((file) => ({
        ...file,
        worktreeId: HOST_ID,
        runtimeEnvironmentId: ENV
      }))
    }
  }
}

it('takes the text along that was typed last before the first settle', async () => {
  const partitions = await moveBeforeFirstSettle()
  saveBeforeSettle([draft('v2', HOST_FILE)])
  partitions.setHandoverSettled(ENV, true, { [HOST_ID]: hostWorkspace }, savedOnHost, 'main')
  expect(read(partitions)).toEqual([[HOST_FILE, 'v2']])
})

it.each([
  ['is undone', 'undo', [[HOST_FILE, 'on host']]],
  ['commits', 'commit', [[HOST_FILE, 'on host', 'moved']]]
])("keeps the host's own text of a file when the move under way %s", async (_, end, expected) => {
  const before = await launch(false)
  savedOnHost = {
    ...getDefaultWorkspaceSession(),
    openFilesByWorktree: {
      [HOST_ID]: [{ ...draft('on host', HOST_FILE), worktreeId: HOST_ID }]
    }
  }
  keepEdits(before, 'move-1', [draft('moved')])
  before.setHandoverSettled(ENV, true, { [HOST_ID]: hostWorkspace }, savedOnHost, 'main')
  if (end === 'undo') {
    putBack.add('move-1')
  } else {
    committed.add('move-1')
  }
  expect(read(before)).toEqual(expected)
})

it.each([
  ['typed on here', [draft('v2')], [[HOST_FILE, 'v2']]],
  ['discarded here', [], []],
  ['unchanged', [draft('v1')], [[HOST_FILE, 'v1']]]
])("never shows the move's own seeded copy as the host's text: %s", async (_, latest, expected) => {
  const partitions = await launch(false)
  keepEdits(partitions, 'move-1', [draft('v1')])
  saveBeforeSettle([draft('v1', HOST_FILE)])
  partitions.setHandoverSettled(ENV, true, { [HOST_ID]: hostWorkspace }, savedOnHost, 'main')
  const { dirtyDraftContent: _saved, ...clean } = draft('v1')
  localFiles = latest.length > 0 ? latest : [clean]
  committed.add('move-1')
  expect(read(partitions)).toEqual(expected)
})

it('leaves no seeded copy on the host when the move under way is undone', async () => {
  const partitions = await launch(false)
  keepEdits(partitions, 'move-1', [draft('v1')])
  saveBeforeSettle([draft('v1', HOST_FILE)])
  partitions.setHandoverSettled(ENV, true, { [HOST_ID]: hostWorkspace }, savedOnHost, 'main')
  putBack.add('move-1')
  expect(read(partitions)).toEqual([])
})

it('puts the hand-over on disk at once, so a crash cannot repeat it', async () => {
  const partitions = await launch()
  keepEdits(partitions, 'move-1', [draft('one')])
  commit(partitions, 'move-1')
  read(partitions)
  const released = readFileSync(join(profileDir, REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME), 'utf8')
  expect(released).toContain('__moved__:move-1')
})

it('counts edits as handed over from the moment they are kept, for good once windows read them', async () => {
  const partitions = await launch()
  const isHandedOver = (id: string): boolean => partitions.overlay.isMoveHandedOver(ENV, id)
  expect(isHandedOver('move-1')).toBe(false)
  keepEdits(partitions, 'move-1', [draft('one')])
  expect(isHandedOver('move-1')).toBe(true)
  commit(partitions, 'move-1')
  read(partitions)
  partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsRemove: [TAB_KEY] })
  expect(isHandedOver('move-1')).toBe(true)

  keepEdits(partitions, 'move-2', [draft('two')])
  putBack.add('move-2')
  read(partitions)
  expect(isHandedOver('move-2')).toBe(false)
})

it('throws when the edits cannot reach the disk', async () => {
  const partitions = await launch()
  rmSync(profileDir, { recursive: true, force: true })
  writeFileSync(profileDir, '')
  expect(() => keepEdits(partitions, 'move-1', [draft('one')])).toThrow()
  commit(partitions, 'move-1')
  expect(read(partitions)).toEqual([])
  open = []
})

it('keeps the drafts saved on disk when a move stages its edits before they are loaded', async () => {
  const before = await launch()
  const held = { ...draft('on host', HOST_FILE), worktreeId: HOST_ID, runtimeEnvironmentId: ENV }
  before.applyDesktopOverlayPatch(ENV, 'main', { draftsSet: { [TAB_KEY]: held } })
  before.dispose()
  const launching = launch()
  const [, early] = open
  expect(() => keepEdits(early, 'move-1', [draft('moved')])).toThrow()
  expect(read(await launching)).toEqual([[HOST_FILE, 'on host']])
})

it('hands the edits over only once the host session is seeded: the windows save until then', () => {
  const { dirtyDraftContent: _saved, ...clean } = draft('', `${UNC}\\b.txt`)
  localFiles = [draft('typed'), clean]
  const cutover = wslMoveCutoverFixture(
    'move-1',
    'destination-committed',
    { rewrittenStores: ['ui-routing'] },
    { repoIds: ['app'] }
  )
  const readNow = (): unknown =>
    readKeptWslMoveUnsavedEdits({ getWorkspaceSession: localSession }, profileDir, 'move-1')
  seedWslMoveCutover(profileDir, cutover)
  expect(readNow()).toBeNull()

  writeWslMoveCutover(profileDir, {
    ...cutover,
    rewrittenStores: ['ui-routing', 'host-session-seed']
  })
  expect(readNow()).toMatchObject({
    [HOST_ID]: [
      { filePath: HOST_FILE, dirtyDraftContent: 'typed' },
      // Saved since: its staged text must go.
      { filePath: '/home/dev/app/b.txt' }
    ]
  })
})

it("seeds the host's own copy of a file with the texts of both spellings it was open under", () => {
  const seeded = { filePath: HOST_FILE, relativePath: 'a.txt', worktreeId: HOST_ID }
  const session = withWslMoveSeededViewState(
    {
      ...getDefaultWorkspaceSession(),
      openFilesByWorktree: { [HOST_ID]: [{ ...seeded, language: 'plaintext' }] }
    },
    {
      openFilesByWorktree: {
        [LOCAL_ID]: [draft('one')],
        'app:://wsl.localhost/Ubuntu/home/dev/app': [draft('two')]
      }
    },
    scope,
    new Set([HOST_ID])
  )
  expect(session?.openFilesByWorktree?.[HOST_ID]).toMatchObject([
    {
      ...seeded,
      runtimeEnvironmentId: ENV,
      dirtyDraftContent: 'one',
      strandedDrafts: [{ dirtyDraftContent: 'two' }]
    }
  ])
})

it('takes up text first typed during the commit when another workspace was removed meanwhile', async () => {
  const partitions = await launch()
  keepEdits(partitions, 'move-1', [])
  partitions.overlay.removeWorkspaces(ENV, ['other::/home/dev/other'])
  localFiles = [draft('late')]
  commit(partitions, 'move-1')
  expect(read(partitions)).toEqual([[HOST_FILE, 'late']])
})

it("hands over a folder workspace's unsaved text, whose key is the same on the host", () => {
  const folder = 'folder:notes'
  const cutover = wslMoveCutoverFixture(
    'move-1',
    'destination-committed',
    { rewrittenStores: ['ui-routing', 'host-session-seed'] },
    { repoIds: [], folderWorkspaceIds: ['notes'] }
  )
  seedWslMoveCutover(profileDir, cutover)
  const text = {
    ...draft('typed', '\\\\wsl.localhost\\Ubuntu\\srv\\notes\\a.txt'),
    worktreeId: folder
  }
  const session = {
    ...getDefaultWorkspaceSession(),
    openFilesByWorktree: { [folder]: [text], 'folder:other': [text] }
  }
  const handed = readKeptWslMoveUnsavedEdits(
    { getWorkspaceSession: () => session },
    profileDir,
    'move-1'
  )
  expect(handed).toMatchObject({
    [folder]: [
      { filePath: '/srv/notes/a.txt', dirtyDraftContent: 'typed', runtimeEnvironmentId: ENV }
    ]
  })
  expect(handed).not.toHaveProperty(['folder:other'])
})
