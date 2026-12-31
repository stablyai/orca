// An older Orca opens a moved project over SSH again: its old session gets newer rows and texts of its own.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as appEnvironment from '#shared/app-lifecycle/app-environment'
import type { OrcadMigrationSourceCutoverPhase } from '#shared/orcad-migration/orcad-migration-source-cutover'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import { pureClientDraftTabKey } from '#shared/workspace-session/pure-client-desktop-overlay'
import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '#shared/workspace-session/workspace-session-state-types'
import { registerSessionHandlers } from '../../../ipc/session'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { RuntimeRehydrationBarrier } from '../../../runtime/window-ownership/runtime-rehydration-barrier'
import { RemoteServerPureClientPartitions } from '../../../runtime/workspace-layout/remote-server-pure-client-partitions'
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
const SERVER = toRuntimeExecutionHostId(ENV)
const SSH = `ssh:${TARGET.id}` as const
const MOVED = 'repo-1::/srv/app'
const ADDED = 'repo-2::/srv/added'

const file = (worktreeId: string, name: string, text: string): PersistedOpenFile => ({
  filePath: `${worktreeId.split('::')[1]}/${name}`,
  relativePath: name,
  worktreeId,
  language: 'typescript',
  dirtyDraftContent: text
})
const draftKey = ({ worktreeId, filePath }: PersistedOpenFile): string =>
  pureClientDraftTabKey(worktreeId, filePath)

let directory: string
let store: Store
let partitions: RemoteServerPureClientPartitions
let call: (channel: string, ...args: unknown[]) => Promise<unknown>

async function launch(): Promise<void> {
  partitions?.dispose()
  store = createSqliteTestStore(Store, { dataFile: join(directory, 'orca-data.json') })
  partitions = new RemoteServerPureClientPartitions()
  partitions.initialize(directory, {
    getLiveWindowKeys: () => ['main'],
    readStoredSession: (hostId) => store.getWorkspaceSession(hostId)
  })
  installOrcadMigrationSettledServerDrafts(partitions.overlay)
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  registerSessionHandlers(
    store,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: one window, which owns everything it reads.
    {
      parts: {
        layout: { remoteServerLayouts: { partitions, isRuntimePartitionFrozen: () => false } },
        resume: { shutdownReconnectFactsFor: (session: unknown) => session },
        window: {
          windowOwnership: {
            ownerOf: () => 'main',
            hasSecondaryClaims: () => false,
            getWindowView: () => null,
            shareOf: () => null,
            updateWindowView: () => {},
            runtimeRehydration: new RuntimeRehydrationBarrier()
          }
        }
      }
    } as unknown as OrcaRuntimeService,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the tests pass each channel its own arguments.
    { handle: (channel, handler) => void handlers.set(channel, handler as never) }
  )
  call = async (channel, ...args) => handlers.get(channel)!(null, ...args)
  await partitions.ready()
}

const readHost = async (hostId: string): Promise<WorkspaceSessionState> =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: what this channel returns.
  (await call('session:get', hostId)) as WorkspaceSessionState

const textsIn = (session: WorkspaceSessionState, worktreeId: string): (string | undefined)[] =>
  (session.openFilesByWorktree?.[worktreeId] ?? []).flatMap((row) => [
    row.dirtyDraftContent,
    ...(row.strandedDrafts ?? []).map((text) => text.dirtyDraftContent)
  ])

const addRepo = (id: string, path: string): unknown =>
  store.addRepo({
    id,
    path,
    displayName: id,
    badgeColor: '#737373',
    addedAt: 1,
    kind: 'git',
    connectionId: TARGET.id
  })

function saveOverSsh(
  openFilesByWorktree: Record<string, PersistedOpenFile[]>,
  visitedAt = 1
): void {
  const lastVisitedAtByWorktreeId = Object.fromEntries(
    Object.keys(openFilesByWorktree).map((worktreeId) => [worktreeId, visitedAt])
  )
  store.parts.sessionSnapshots.setWorkspaceSession(
    { ...getDefaultWorkspaceSession(), openFilesByWorktree, lastVisitedAtByWorktreeId },
    SSH
  )
}

function writeCommittedMove(
  supersedesMigrationId?: string,
  phase: OrcadMigrationSourceCutoverPhase = 'destination-committed',
  isSourceRetained = false
): string {
  const manifest = createOrcadMigrationManifest(store, TARGET, { destinationEnvironmentId: ENV })
  writeOrcadMigrationSourceCutover(directory, {
    version: 1,
    ...(supersedesMigrationId ? { supersedesMigrationId } : {}),
    migrationId: manifest.migrationId,
    phase,
    startedAt: manifest.createdAt,
    updatedAt: manifest.createdAt,
    ...(isSourceRetained ? { sourceRetainedAt: manifest.createdAt } : {}),
    destinationEnvironmentId: ENV,
    destinationName: 'Managed',
    sshTargetId: TARGET.id,
    sshTargetGeneration: TARGET.generation,
    manifestSha256: manifest.manifestSha256,
    provenPtyIds: [],
    manifest
  })
  return manifest.migrationId
}

async function moveUnsavedText(): Promise<string> {
  addRepo('repo-1', '/srv/app')
  saveOverSsh({ [MOVED]: [file(MOVED, 'a.ts', 'moved')] })
  const migrationId = writeCommittedMove()
  await partitions.ready()
  await retainOrcadMigrationSource(directory, migrationId, store)
  store.parts.sshTargets.updateSshTarget(TARGET.id, { orcadFence: { environmentId: ENV } })
  return migrationId
}

function settleOnServer(): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an empty workspace; the texts need no tab.
  const listed = {
    [MOVED]: { worktreeId: MOVED, groups: [], tabs: [], editorFiles: [], browserTabs: [] }
  } as unknown as Record<string, PublishedWorkspaceLayout>
  partitions.onPureClientActivated(ENV)
  partitions.setHandoverSettled(ENV, true, listed, store.getWorkspaceSession(SERVER), 'main')
}

/** The window replaced the moved text by a newer one. */
async function moveAndTypeOnServer(): Promise<string> {
  const migrationId = await moveUnsavedText()
  settleOnServer()
  await readHost(SERVER)
  const typed = file(MOVED, 'a.ts', 'typed on the server')
  partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsSet: { [draftKey(typed)]: typed } })
  expect(textsIn(await readHost(SERVER), MOVED)).toEqual(['typed on the server'])
  return migrationId
}

/** The older Orca shows the moved project over SSH, and a project is added there. */
function useOlderOrca(movedTexts: PersistedOpenFile[]): void {
  addRepo('repo-2', '/srv/added')
  saveOverSsh({ [MOVED]: movedTexts, [ADDED]: [file(ADDED, 'b.ts', 'in the added project')] })
}

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'orcad-changed-source-'))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the profile's folder is read.
  vi.spyOn(appEnvironment, 'getAppEnvironment').mockReturnValue({
    getPath: () => directory
  } as unknown as ReturnType<typeof appEnvironment.getAppEnvironment>)
  await launch()
  store.parts.sshTargets.addSshTarget(TARGET)
})

afterEach(async () => {
  installOrcadMigrationSettledServerDrafts(null)
  partitions.dispose()
  await closeTestStores()
  vi.restoreAllMocks()
  rmSync(directory, { recursive: true, force: true })
})

it('shows only the added project of the old session, and keeps the rows of the moved one', async () => {
  await moveAndTypeOnServer()
  useOlderOrca([file(MOVED, 'a.ts', 'moved')])
  await store.flushPendingOrThrowAsync()
  await launch()

  expect(await call('session:list-host-ids')).toContain(SSH)
  const read = await readHost(SSH)
  expect(textsIn(read, ADDED)).toEqual(['in the added project'])
  expect(textsIn(read, MOVED)).toEqual([])
  expect(textsIn(await readHost(SERVER), MOVED)).toEqual(['typed on the server'])

  await call('session:set', { ...read, lastVisitedAtByWorktreeId: { [ADDED]: 2 } }, SSH)
  expect(store.getWorkspaceSession(SSH).lastVisitedAtByWorktreeId).toEqual({
    [MOVED]: 1,
    [ADDED]: 2
  })
})

it('draws no layout of the old session for a moved project', async () => {
  await moveAndTypeOnServer()
  useOlderOrca([file(MOVED, 'a.ts', 'moved')])
  await store.flushPendingOrThrowAsync()
  await launch()

  const drawn = new Set<string>()
  const watch = (): (() => void) => {
    const { snapshot, unsubscribe } = new OrcaRuntimeService(
      store
    ).parts.layout.subscribeWorkspaceLayouts((event) => {
      for (const { key } of event.type === 'records' ? event.workspaces : []) {
        drawn.add(key)
      }
    })
    snapshot.forEach(({ key }) => drawn.add(key))
    return unsubscribe
  }
  const stopBeforeMark = watch()
  await readHost(SSH)
  await Promise.resolve()
  stopBeforeMark()
  expect([...drawn]).toEqual([ADDED])

  drawn.clear()
  watch()()
  expect([...drawn]).toEqual([ADDED])
})

it('takes an added project out of the drawn layout once it is moved too', async () => {
  const firstMove = await moveAndTypeOnServer()
  useOlderOrca([])
  await store.flushPendingOrThrowAsync()
  await launch()
  await readHost(SSH)

  const removed: string[] = []
  const { snapshot, unsubscribe } = new OrcaRuntimeService(
    store
  ).parts.layout.subscribeWorkspaceLayouts((event) => {
    for (const { key, change } of event.type === 'records' ? event.workspaces : []) {
      if (change === 'removed') {
        removed.push(key)
      }
    }
  })
  expect(snapshot.map(({ key }) => key)).toEqual([ADDED])
  writeCommittedMove(firstMove)
  await Promise.resolve()
  unsubscribe()
  expect(removed).toEqual([ADDED])
})

it('offers a text typed in the older Orca beside the one of the server, once', async () => {
  await moveAndTypeOnServer()
  useOlderOrca([
    file(MOVED, 'a.ts', 'typed in the older Orca'),
    file(MOVED, 'c.ts', 'another file')
  ])
  await store.flushPendingOrThrowAsync()
  await launch()

  const read = await readHost(SERVER)
  expect(textsIn(read, MOVED)).toEqual([
    'typed on the server',
    'typed in the older Orca',
    'another file'
  ])
  partitions.applyDesktopOverlayPatch(ENV, 'main', {
    draftsRemove: (read.openFilesByWorktree?.[MOVED] ?? []).map(draftKey)
  })
  expect(textsIn(await readHost(SERVER), MOVED)).toEqual([])
  partitions.overlay.flushOrThrow()

  saveOverSsh({
    [MOVED]: [file(MOVED, 'd.ts', 'typed later'), file(MOVED, 'c.ts', 'another file')]
  })
  await store.flushPendingOrThrowAsync()
  await launch()
  expect(textsIn(await readHost(SERVER), MOVED)).toEqual(['typed later'])
})

async function restart(): Promise<void> {
  await store.flushPendingOrThrowAsync()
  partitions.overlay.flushOrThrow()
  await launch()
}

it('offers a text typed in the older Orca when it changed nothing else, once', async () => {
  await moveAndTypeOnServer()
  saveOverSsh({
    [MOVED]: [file(MOVED, 'a.ts', 'moved'), file(MOVED, 'c.ts', 'typed in the older Orca')]
  })
  await restart()

  expect(await call('session:list-host-ids')).not.toContain(SSH)
  const read = await readHost(SERVER)
  expect(textsIn(read, MOVED)).toEqual(['typed on the server', 'typed in the older Orca'])
  partitions.applyDesktopOverlayPatch(ENV, 'main', {
    draftsRemove: (read.openFilesByWorktree?.[MOVED] ?? []).map(draftKey)
  })
  await restart()
  expect(textsIn(await readHost(SERVER), MOVED)).toEqual([])
})

it('does not bring back a moved text edited before the window settled on the server', async () => {
  await moveUnsavedText()
  const edited = { ...file(MOVED, 'a.ts', 'edited since'), runtimeEnvironmentId: ENV }
  store.parts.sessionSnapshots.setWorkspaceSession(
    { ...getDefaultWorkspaceSession(), openFilesByWorktree: { [MOVED]: [edited] } },
    SERVER
  )
  await restart()
  expect(textsIn(await readHost(SERVER), MOVED)).toEqual(['edited since'])
})

/** By a version that recorded only the move, not its texts. */
async function moveWithoutRecordOfTexts(): Promise<void> {
  addRepo('repo-1', '/srv/app')
  saveOverSsh({ [MOVED]: [file(MOVED, 'a.ts', 'moved, discarded since')] })
  writeCommittedMove(undefined, 'destination-committed', true)
  store.parts.sshTargets.updateSshTarget(TARGET.id, { orcadFence: { environmentId: ENV } })
}

it('keeps the moved texts of an earlier version to itself, and offers one typed after that', async () => {
  await moveWithoutRecordOfTexts()
  for (let start = 0; start < 2; start += 1) {
    await restart()
    expect(textsIn(await readHost(SERVER), MOVED)).toEqual([])
  }
  settleOnServer()

  saveOverSsh({
    [MOVED]: [file(MOVED, 'a.ts', 'moved, discarded since'), file(MOVED, 'c.ts', 'typed later')]
  })
  await restart()
  expect(textsIn(await readHost(SERVER), MOVED)).toEqual(['typed later'])
})

it('offers a text typed before this version when the older Orca opened the project since the move', async () => {
  await moveWithoutRecordOfTexts()
  saveOverSsh({ [MOVED]: [file(MOVED, 'c.ts', 'typed before the update')] }, Date.UTC(2100, 0))
  await restart()
  expect(textsIn(await readHost(SERVER), MOVED)).toEqual(['typed before the update'])
})

it.each([
  [
    'opened the project',
    (texts: PersistedOpenFile[]) => saveOverSsh({ [MOVED]: texts }, Date.UTC(2100, 0))
  ],
  ['added a project', useOlderOrca]
])('offers a text it only noted before, once the older Orca %s', async (_, useAgain) => {
  await moveWithoutRecordOfTexts()
  await partitions.ready()
  settleOnServer()
  const texts = [file(MOVED, 'c.ts', 'typed with no trace of a visit')]
  saveOverSsh({ [MOVED]: texts })
  await restart()
  expect(textsIn(await readHost(SERVER), MOVED)).toEqual([])

  useAgain(texts)
  await restart()
  expect(textsIn(await readHost(SERVER), MOVED)).toEqual(['typed with no trace of a visit'])
})

it('still shows an added project in the old session while its own move is not finished', async () => {
  const firstMove = await moveAndTypeOnServer()
  useOlderOrca([])
  await restart()
  await readHost(SSH)
  writeCommittedMove(firstMove, 'destination-staged')
  expect(textsIn(await readHost(SSH), ADDED)).toEqual(['in the added project'])
})

it('leaves a text the server holds already as the window saved it', async () => {
  await moveAndTypeOnServer()
  const before = await readHost(SERVER)
  useOlderOrca([file(MOVED, 'a.ts', 'typed on the server')])
  await store.flushPendingOrThrowAsync()
  await launch()
  expect((await readHost(SERVER)).openFilesByWorktree).toEqual(before.openFilesByWorktree)
})

it('offers a moved text whose only copy for the server an older Orca dropped', async () => {
  await moveUnsavedText()
  useOlderOrca([file(MOVED, 'a.ts', 'moved')])
  store.parts.sessionSnapshots.setWorkspaceSession(getDefaultWorkspaceSession(), SERVER)
  await store.flushPendingOrThrowAsync()
  partitions.overlay.flushOrThrow()
  await launch()
  await readHost(SERVER)
  expect(await partitions.overlay.listUnsavedFiles(ENV)).toHaveLength(1)
})
