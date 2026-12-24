// A window that already settled on the host reads its unsaved edits from the desktop overlay only.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { pureClientDraftTabKey } from '../../../../shared/workspace-session/pure-client-desktop-overlay'
import type { PersistedOpenFile } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { WslMoveCutover } from '../../../../shared/wsl-move/wsl-move-cutover'
import type { PublishedWorkspaceLayout } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { RemoteServerPureClientPartitions } from '../../../runtime/workspace-layout/remote-server-pure-client-partitions'
import { wslMoveCutoverFixture } from '../../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { writeWslMoveCutover } from '../cutover-recovery/wsl-move-cutover-journal'
import { seedWslMoveCutover } from '../../__fixtures__/wsl-mover/wsl-move-journal-seeding'
import {
  keepWslMoveUnsavedEdits,
  readKeptWslMoveUnsavedEdits,
  wslMoveUnsavedEdits
} from './wsl-move-unsaved-edits'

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
/** The local session as it is now: typing goes on after the edits were kept. */
let localFiles: PersistedOpenFile[]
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
  inScope: (id: string) => id.startsWith('app::'),
  worktreeId: () => HOST_ID,
  path: (path: string) => `/home/dev/app/${path.split('\\').at(-1)}`,
  destinationEnvironmentId: ENV
}

async function launch(): Promise<RemoteServerPureClientPartitions> {
  const partitions = new RemoteServerPureClientPartitions()
  partitions.initialize(profileDir, {
    getLiveWindowKeys: () => ['main'],
    readStoredSession: () => getDefaultWorkspaceSession(),
    readMovedDrafts: (id) =>
      committed.has(id) ? wslMoveUnsavedEdits(localSession(), scope) : null,
    isMoveReloadPending: () => reloadPending
  })
  await partitions.ready()
  partitions.onPureClientActivated(ENV)
  partitions.setHandoverSettled(ENV, true, {}, getDefaultWorkspaceSession(), 'main')
  open.push(partitions)
  return partitions
}

function keepEdits(
  partitions: RemoteServerPureClientPartitions,
  migrationId: string,
  files: PersistedOpenFile[]
): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the scope and paths read only these.
  const cutover = {
    migrationId,
    destinationEnvironmentId: ENV,
    manifest: {
      source: { distro: 'Ubuntu', scopeRepoIds: ['app'], scopeFolderWorkspaceIds: [] },
      payload: {
        repositories: [{ id: 'app', path: '/home/dev/app' }],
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

beforeEach(() => {
  profileDir = mkdtempSync(join(tmpdir(), 'wsl-move-edits-'))
  committed = new Set()
  localFiles = []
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

it('takes up the first text typed after a commit request, also after a crash', async () => {
  keepEdits(await launch(), 'move-1', [])
  localFiles = [draft('late')]
  const after = await launch()
  commit(after, 'move-1')
  expect(read(after)).toEqual([[HOST_FILE, 'late']])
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

it('replaces what an earlier move carried when the project was taken back and moves again', async () => {
  const partitions = await launch()
  keepEdits(partitions, 'move-1', [draft('old'), draft('dropped', `${UNC}\\b.txt`)])
  commit(partitions, 'move-1')
  expect(read(partitions)).toHaveLength(2)
  keepEdits(partitions, 'move-2', [draft('new')])
  commit(partitions, 'move-2')
  expect(read(partitions)).toEqual([[HOST_FILE, 'new']])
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

it('hands the edits over only once the host session is seeded: the windows save until then', () => {
  localFiles = [draft('typed')]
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
    [HOST_ID]: [{ filePath: HOST_FILE, dirtyDraftContent: 'typed' }]
  })
})
