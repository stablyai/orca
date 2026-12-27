// Windows that settled on a server never read its saved session again, where a move renames its drafts.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { OrcadMigrationSourceCutover } from '../../../../shared/orcad-migration/orcad-migration-source-cutover'
import { admitSshConnectionState } from '../../../../shared/remote-runtime/ssh/ssh-retained-payload-admission'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { PublishedWorkspaceLayout } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { pureClientDraftTabKey } from '../../../../shared/workspace-session/pure-client-desktop-overlay'
import type { PersistedOpenFile } from '../../../../shared/workspace-session/workspace-session-state-types'
import { REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME } from '../../../runtime/workspace-layout/remote-server-desktop-overlay-store'
import { REMOTE_SERVER_LAST_SEEN_FILE_NAME } from '../../../runtime/workspace-layout/remote-server-last-seen-store'
import { RemoteServerPureClientPartitions } from '../../../runtime/workspace-layout/remote-server-pure-client-partitions'
import { registerSessionReadAndFlushHandlers } from '../../../ipc/session-write-trace'
import {
  setConnectionManager,
  setCurrentRuntime
} from '../../../ssh/application/ssh-application-context'
import { getPublicSshState } from '../../../ssh/application/ssh-renderer-broadcast'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { SshConnectionManager } from '../../../ssh/connection/ssh-connection-manager'
import { Store } from '../../loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence-test-harness'
import { writeOrcadMigrationSourceCutover } from '../cutover-journals/orcad-migration-cutover-journal'
import { createOrcadMigrationManifest } from '../source/catalog/orcad-migration-manifest-export'
import {
  installOrcadMigrationSettledServerDrafts,
  retainOrcadMigrationSource
} from './orcad-migration-source-retention'

const TARGET = {
  id: 'ssh-prod',
  label: 'Production',
  host: 'prod.example.com',
  port: 22,
  username: 'deploy',
  generation: 2
}
const ENV = 'env-1'
const HOST = toRuntimeExecutionHostId(ENV)
const WORKTREE = 'repo-1::/srv/app'
const FILE = '/srv/app/a.ts'
const TAB_KEY = pureClientDraftTabKey(WORKTREE, FILE)

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an empty workspace; the edits need no tab.
const movedWorkspace = {
  worktreeId: WORKTREE,
  groups: [],
  tabs: [],
  editorFiles: [],
  browserTabs: []
} as unknown as PublishedWorkspaceLayout

const file = (dirtyDraftContent: string): PersistedOpenFile => ({
  filePath: FILE,
  relativePath: 'a.ts',
  worktreeId: WORKTREE,
  language: 'typescript',
  dirtyDraftContent
})

type SessionGet = (
  event: null,
  hostId: string,
  options?: { workspaceKeys?: string[]; deferHydrationConfirm?: boolean }
) => Promise<unknown>

/** The window's read of the server's saved session, through the app's own handler. */
async function readInWindow(options?: Parameters<SessionGet>[2]): Promise<void> {
  const handlers = new Map<string, (...args: never[]) => unknown>()
  registerSessionReadAndFlushHandlers(store, windowRuntime(), () => {}, {
    handle: (channel, handler) => void handlers.set(channel, handler)
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler registered for this channel.
  await (handlers.get('session:get') as SessionGet)(null, HOST, options)
}

/** Whether the host's status tells the user that unsaved edits show after a restart. */
function saysEditsShowAfterRestart(): boolean {
  setCurrentRuntime(windowRuntime())
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the status reads only the state.
  setConnectionManager({
    getState: () => ({
      targetId: TARGET.id,
      status: 'connected',
      error: null,
      reconnectAttempt: 0,
      managedServer: { kind: 'managed', environmentId: ENV }
    })
  } as unknown as SshConnectionManager)
  // As the window gets it: the preload admits each field on its own.
  const status = admitSshConnectionState(getPublicSshState(TARGET.id), TARGET.id)?.managedServer
  return status?.kind === 'managed' && status.unsavedEditsAfterRestart === true
}

const windowRuntime = (): OrcaRuntimeService =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: one window, which owns everything it reads.
  ({
    parts: { layout: { remoteServerLayouts: { partitions } } },
    windowOwnership: {
      ownerOf: () => 'main',
      hasSecondaryClaims: () => false,
      getWindowView: () => null,
      shareOf: () => null
    }
  }) as unknown as OrcaRuntimeService

let directory: string
let store: Store
let partitions: RemoteServerPureClientPartitions

async function launch(): Promise<void> {
  partitions = new RemoteServerPureClientPartitions()
  partitions.initialize(directory, {
    getLiveWindowKeys: () => ['main'],
    readStoredSession: (hostId) => store.getWorkspaceSession(hostId)
  })
  installOrcadMigrationSettledServerDrafts(partitions.overlay)
  await partitions.ready()
  partitions.onPureClientActivated(ENV)
}

/** Commits a move of the project, whose file holds unsaved text, to the server. */
function commitMove(
  laterMove?: Pick<OrcadMigrationSourceCutover, 'supersedesMigrationId'>
): string {
  const manifest = createOrcadMigrationManifest(store, TARGET, { destinationEnvironmentId: ENV })
  writeOrcadMigrationSourceCutover(directory, {
    version: 1,
    migrationId: manifest.migrationId,
    phase: 'destination-committed',
    startedAt: manifest.createdAt,
    updatedAt: manifest.createdAt,
    destinationEnvironmentId: ENV,
    destinationName: 'Managed',
    sshTargetId: TARGET.id,
    sshTargetGeneration: TARGET.generation,
    manifestSha256: manifest.manifestSha256,
    provenPtyIds: [],
    ...laterMove,
    manifest
  })
  return manifest.migrationId
}

/** Starts again with no window settled on the server yet. */
async function launchUnsettled(): Promise<void> {
  partitions.dispose()
  rmSync(join(directory, REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME))
  rmSync(join(directory, REMOTE_SERVER_LAST_SEEN_FILE_NAME))
  await launch()
}

const readRows = (): PersistedOpenFile[] =>
  partitions.readLastSeenSession(HOST)?.openFilesByWorktree?.[WORKTREE] ?? []

const readTexts = (): (string | undefined)[] =>
  readRows().flatMap((row) => [
    row.dirtyDraftContent,
    ...(row.strandedDrafts ?? []).map((text) => text.dirtyDraftContent)
  ])

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'orcad-settled-drafts-'))
  store = createSqliteTestStore(Store, { dataFile: join(directory, 'orca-data.json') })
  store.parts.sshTargets.addSshTarget(TARGET)
  store.addRepo({
    id: 'repo-1',
    path: '/srv/app',
    displayName: 'App',
    badgeColor: '#737373',
    addedAt: 1,
    kind: 'git',
    connectionId: TARGET.id
  })
  store.parts.sessionSnapshots.setWorkspaceSession(
    {
      ...getDefaultWorkspaceSession(),
      openFilesByWorktree: { [WORKTREE]: [file('typed over SSH')] }
    },
    `ssh:${TARGET.id}`
  )
  await launch()
  partitions.setHandoverSettled(ENV, true, {}, store.getWorkspaceSession(HOST), 'main')
})

afterEach(async () => {
  installOrcadMigrationSettledServerDrafts(null)
  setConnectionManager(null)
  setCurrentRuntime(undefined)
  partitions.dispose()
  await closeTestStores()
  rmSync(directory, { recursive: true, force: true })
})

it('keeps the edit beside what an open window types in the file before it reads the edit', async () => {
  await retainOrcadMigrationSource(directory, commitMove(), store)
  partitions.setHandoverSettled(ENV, true, { [WORKTREE]: movedWorkspace }, null, 'main')
  partitions.applyDesktopOverlayPatch(ENV, 'main', {
    draftsSet: { [TAB_KEY]: file('typed on the server') }
  })
  partitions.dispose()

  await launch()
  expect(readTexts()).toEqual(['typed on the server', 'typed over SSH'])
})

it('does not bring a discarded edit back when a move is finished again', async () => {
  const migrationId = commitMove()
  const retained = await retainOrcadMigrationSource(directory, migrationId, store)
  partitions.setHandoverSettled(ENV, true, { [WORKTREE]: movedWorkspace }, null, 'main')
  expect(readTexts()).toEqual(['typed over SSH'])
  partitions.overlay.moved.noteWindowRead(ENV, 'main')
  partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsRemove: [TAB_KEY] })
  expect(readTexts()).toEqual([])

  // A crash before the journal recorded the finished move.
  writeOrcadMigrationSourceCutover(directory, { ...retained, sourceRetainedAt: undefined })
  await retainOrcadMigrationSource(directory, migrationId, store)
  expect(readTexts()).toEqual([])
})

it('sets the edit apart once a window that never showed it ends its own edit of the file', async () => {
  await retainOrcadMigrationSource(directory, commitMove(), store)
  partitions.setHandoverSettled(ENV, true, { [WORKTREE]: movedWorkspace }, null, 'main')
  // A window that connects again reports every file it has open without unsaved text.
  partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsRemove: [TAB_KEY] })
  expect(readRows()).toMatchObject([{ filePath: FILE, dirtyDraftContent: 'typed over SSH' }])

  partitions.applyDesktopOverlayPatch(ENV, 'main', {
    draftsSet: { [TAB_KEY]: file('typed on the server') }
  })
  partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsRemove: [TAB_KEY] })
  partitions.dispose()

  await launch()
  // No tab has this path, so the window opens the text as a recovered copy, named after the file.
  const [apart, ...others] = readRows()
  expect(others).toEqual([])
  expect(apart).toMatchObject({ dirtyDraftContent: 'typed over SSH', fromProjectMove: true })
  expect(apart?.filePath).not.toBe(FILE)
  expect(posix.basename(apart!.filePath)).toBe('a.ts')

  partitions.applyDesktopOverlayPatch(ENV, 'main', {
    draftsRemove: [pureClientDraftTabKey(WORKTREE, apart!.filePath)]
  })
  expect(readRows()).toEqual([])
})

it('leaves the edit on its file when the tab with a newer text goes to another window', async () => {
  await retainOrcadMigrationSource(directory, commitMove(), store)
  partitions.setHandoverSettled(ENV, true, { [WORKTREE]: movedWorkspace }, null, 'main')
  partitions.applyDesktopOverlayPatch(ENV, 'main', {
    draftsSet: { [TAB_KEY]: file('typed on the server') }
  })
  partitions.applyDesktopOverlayPatch(
    ENV,
    'main',
    { draftsRemove: [TAB_KEY] },
    { draft: (tabKey) => tabKey === TAB_KEY }
  )
  expect(readRows().map((row) => row.filePath)).toEqual([FILE])
  expect(readTexts()).toEqual(['typed on the server', 'typed over SSH'])
})

it.each([
  ['a read that draws only moved-in workspaces', { deferHydrationConfirm: true }, true],
  ['a read of named workspaces', { workspaceKeys: [WORKTREE] }, true],
  ['a read of everything', undefined, false]
])(
  'after %s, a clean report ends the moved edit only if the window showed it',
  async (_, options, keepsEdit) => {
    expect(saysEditsShowAfterRestart()).toBe(false)
    await retainOrcadMigrationSource(directory, commitMove(), store)
    partitions.setHandoverSettled(ENV, true, { [WORKTREE]: movedWorkspace }, null, 'main')
    expect(saysEditsShowAfterRestart()).toBe(true)

    await readInWindow(options)
    expect(saysEditsShowAfterRestart()).toBe(keepsEdit)
    partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsRemove: [TAB_KEY] })
    expect(readTexts()).toEqual(keepsEdit ? ['typed over SSH'] : [])
  }
)

it('does not bring back an edit discarded before any window settled on the server', async () => {
  await launchUnsettled()
  await retainOrcadMigrationSource(directory, commitMove(), store)
  expect(store.getWorkspaceSession(HOST).openFilesByWorktree?.[WORKTREE]).toMatchObject([
    { dirtyDraftContent: 'typed over SSH' }
  ])
  store.parts.sessionSnapshots.setWorkspaceSession(
    { ...store.getWorkspaceSession(HOST), openFilesByWorktree: { [WORKTREE]: [] } },
    HOST
  )
  partitions.setHandoverSettled(
    ENV,
    true,
    { [WORKTREE]: movedWorkspace },
    store.getWorkspaceSession(HOST),
    'main'
  )
  expect(readTexts()).toEqual([])
})

it('keeps and announces the edit of a later move made before any window settled on the server', async () => {
  await launchUnsettled()
  await retainOrcadMigrationSource(
    directory,
    commitMove({ supersedesMigrationId: 'first-move' }),
    store
  )
  expect(saysEditsShowAfterRestart()).toBe(true)

  partitions.setHandoverSettled(
    ENV,
    true,
    { [WORKTREE]: movedWorkspace },
    store.getWorkspaceSession(HOST),
    'main'
  )
  // The open window has the file without unsaved text.
  partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsRemove: [TAB_KEY] })
  expect(readTexts()).toEqual(['typed over SSH'])
  expect(saysEditsShowAfterRestart()).toBe(true)
})

/** What an open window saves for the server until it settles on it. */
function saveInWindow(rows: PersistedOpenFile[]): void {
  store.parts.sessionSnapshots.setWorkspaceSession(
    {
      ...store.getWorkspaceSession(HOST),
      unifiedTabs: { [WORKTREE]: [] },
      tabGroups: { [WORKTREE]: [] },
      openFilesByWorktree: { [WORKTREE]: rows }
    },
    HOST
  )
  partitions.overlay.noteSavedSession(ENV, 'main', true)
}

const { dirtyDraftContent: _text, ...cleanRow } = file('')

it.each([
  ['with nothing read since', null, [cleanRow], ['typed over SSH']],
  ['with its own text in the file', null, [file('own')], ['own', 'typed over SSH']],
  [
    'after a read of named workspaces',
    { workspaceKeys: [WORKTREE] },
    [cleanRow],
    ['typed over SSH']
  ],
  ['after a deferred read', { deferHydrationConfirm: true }, [cleanRow], ['typed over SSH']],
  ['after it read and showed the edit', undefined, [cleanRow], []]
])(
  'a window saving before it settles ends a later move’s edit only if it showed it: %s',
  async (_, options, rows, texts) => {
    await launchUnsettled()
    await retainOrcadMigrationSource(
      directory,
      commitMove({ supersedesMigrationId: 'first-move' }),
      store
    )
    if (options !== null) {
      await readInWindow(options)
    }
    // A save that leaves the file's row as the move wrote it goes first.
    partitions.overlay.noteSavedSession(ENV, 'main', true)
    saveInWindow(rows)
    partitions.setHandoverSettled(
      ENV,
      true,
      { [WORKTREE]: movedWorkspace },
      store.getWorkspaceSession(HOST),
      'main'
    )
    expect(readTexts().filter((text) => text !== undefined)).toEqual(texts)
  }
)

it('keeps an unread edit over Disconnect until the window read it and then discards it', async () => {
  await retainOrcadMigrationSource(directory, commitMove(), store)
  partitions.setHandoverSettled(ENV, true, { [WORKTREE]: movedWorkspace }, null, 'main')
  partitions.onConnectionRetired(ENV)
  const savedTexts = async (): Promise<string[]> => partitions.overlay.listUnsavedFiles(ENV)

  saveInWindow([file('typed over SSH')])
  saveInWindow([cleanRow])
  expect(await savedTexts()).toHaveLength(1)

  await readInWindow()
  saveInWindow([file('typed over SSH')])
  saveInWindow([cleanRow])
  expect(await savedTexts()).toEqual([])
})

it('ends a later move’s edit the window discards in its first save after showing it', async () => {
  await launchUnsettled()
  await retainOrcadMigrationSource(
    directory,
    commitMove({ supersedesMigrationId: 'first-move' }),
    store
  )
  await readInWindow()
  saveInWindow([cleanRow])
  partitions.setHandoverSettled(
    ENV,
    true,
    { [WORKTREE]: movedWorkspace },
    store.getWorkspaceSession(HOST),
    'main'
  )
  expect(readTexts().filter((text) => text !== undefined)).toEqual([])
})

it('keeps two texts of a closed window apart that the main window discarded its own text over', async () => {
  const setApartAfterReconnect = (text: string): void => {
    partitions.applyDesktopOverlayPatch(ENV, 'win-2', { draftsSet: { [TAB_KEY]: file(text) } })
    partitions.onConnectionRetired(ENV)
    partitions.onPureClientActivated(ENV)
    partitions.setHandoverSettled(ENV, true, { [WORKTREE]: movedWorkspace }, null, 'main')
    partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsSet: { [TAB_KEY]: file('own') } })
    partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsRemove: [TAB_KEY] })
  }
  await retainOrcadMigrationSource(directory, commitMove(), store)
  setApartAfterReconnect('first')
  setApartAfterReconnect('second')
  expect(readTexts()).toEqual(['first', 'second'])
})

it('forgets a kept text of a closed window that a window read after Disconnect and then discarded', async () => {
  partitions.applyDesktopOverlayPatch(ENV, 'win-2', { draftsSet: { [TAB_KEY]: file('first') } })
  partitions.onConnectionRetired(ENV)
  partitions.onPureClientActivated(ENV)
  partitions.setHandoverSettled(ENV, true, { [WORKTREE]: movedWorkspace }, null, 'main')
  await readInWindow()
  expect(readTexts()).toEqual(['first'])
  partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsRemove: [TAB_KEY] })
  expect(readTexts()).toEqual([])
})
