// No window save keeps a teammate's workspace or the owner's view of one, through every path a window
// writes by and the load of an older build's save. Real session handlers, checkpoint and Store.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', async (original) => ({
  ...(await original<object>()),
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      handlers.set(channel, handler)
  }
}))

import { closeTestStores, createStore, testState, writeDataFile } from './persistence-test-harness'
import { registerSessionHandlers } from '../ipc/session'
import { createRendererShutdownCheckpointService } from '../core-desktop/renderer-shutdown-checkpoint-service'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { Store } from './loading-store/store'
import { windowSessionWrite, withoutTeammateWorkspaces } from './window-session-write'
import { getDefaultPersistedState } from '../../shared/orca-profiles/constants'
import {
  OWNER_VIEW_ACCOUNT,
  personWorkspaceKey
} from '../../shared/workspace/identity/person-workspace-key'
import {
  teammateViewHostId,
  teammateViewOwner
} from '../../shared/workspace/identity/teammate-view-owner-name'
import { toRemoteRuntimePtyId } from '../../shared/remote-runtime/remote-runtime-pty-id'
import type { ExecutionHostId } from '../../shared/execution-host/execution-host'
import type { WorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { TEAMMATE_HOMES_SESSION_PARTITION as TEAM } from '../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionEntriesPatch } from '../../shared/workspace-session/workspace-session-entries-patch'
import { isWorkspaceSessionRecord } from '../../shared/workspace-session/workspace-session-host-records'
import { ownedEditorFileId } from '../../shared/workspace-session/workspace-session-pane-ownership'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../shared/workspace-session/workspace-session-state-types'
import { WORKSPACE_SESSION_FIELD_OWNERSHIP } from '../../shared/workspace-session/workspace-session-host-field-ownership'

const VIEW = personWorkspaceKey({ folderWorkspaceId: 'home-1', botId: 'bot-1', accountId: 'mate' })
const NOW = 1_700_000_000_000

type Workspace = { id: string; env: string; n: string }
const OWN: Workspace = { id: 'folder:own-1', env: 'env-1', n: 'own' }
const VIEWED: Workspace = { id: VIEW, env: teammateViewOwner(VIEW), n: 'view' }

const leaf = (w: Workspace) => `00000000-0000-4000-8000-00000000000${w === OWN ? 1 : 2}`
const tab = (w: Workspace) => `${w.n}-tab`
const pane = (w: Workspace) => `${tab(w)}:${leaf(w)}`
const file = (w: Workspace) => `/${w.n}/notes.md`
const byWorkspace = <T>(ws: readonly Workspace[], value: (w: Workspace) => T) =>
  Object.fromEntries(ws.map((w) => [w.id, value(w)]))
const by = <T>(
  ws: readonly Workspace[],
  key: (w: Workspace) => string,
  value: (w: Workspace) => T
) => Object.fromEntries(ws.map((w) => [key(w), value(w)]))

/** One entry per workspace in every saved field; a new field fails to compile until it has one. */
const FIELDS: {
  [F in keyof WorkspaceSessionState]-?: (ws: readonly Workspace[]) => WorkspaceSessionState[F]
} = {
  activeRepoId: () => null,
  activeWorktreeId: (ws) => ws.at(-1)!.id,
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an older build saved a view's key here; the saved type never holds one.
  activeWorkspaceKey: (ws) => ws.at(-1)!.id as WorkspaceKey,
  activeWorkspaceExecutionHostId: () => 'local',
  activeTabId: (ws) => tab(ws.at(-1)!),
  browserUrlHistory: () => [],
  workspaceDocHistory: (ws) =>
    ws.map((w) => ({
      docLocation: { kind: 'workspace-doc', worktreeId: w.id, filePath: file(w) },
      title: 'notes.md',
      lastVisitedAt: NOW,
      visitCount: 1
    })),
  activeConnectionIdsAtShutdown: () => [],
  clientHostedBrowserCloseIntentsByEnvironment: (ws) =>
    by(
      ws,
      (w) => w.env,
      (w) => [{ browserPageId: `${w.n}-page`, worktreeId: w.id, closedAt: NOW }]
    ),
  pairedTerminalTabCloseIntentsByEnvironment: (ws) =>
    by(
      ws,
      (w) => w.env,
      (w) => [{ hostTabIds: [tab(w)], worktreeId: w.id, closedAt: NOW }]
    ),
  tabsByWorktree: (ws) =>
    byWorkspace(ws, (w) => [
      {
        id: tab(w),
        ptyId: null,
        worktreeId: w.id,
        title: 'Terminal 1',
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: NOW
      }
    ]),
  openFilesByWorktree: (ws) =>
    byWorkspace(ws, (w) =>
      w === VIEWED
        ? [
            // Viewed workspace shares the owner's physical folder path (mirrored runtime file) plus a legacy bare-path file.
            {
              filePath: file(OWN),
              relativePath: 'notes.md',
              worktreeId: w.id,
              language: 'markdown',
              runtimeEnvironmentId: w.env
            },
            { filePath: file(w), relativePath: 'notes.md', worktreeId: w.id, language: 'markdown' }
          ]
        : [{ filePath: file(w), relativePath: 'notes.md', worktreeId: w.id, language: 'markdown' }]
    ),
  activeFileIdByWorktree: (ws) => byWorkspace(ws, file),
  activeBrowserTabIdByWorktree: (ws) => byWorkspace(ws, (w) => `${w.n}-bw`),
  activeTabTypeByWorktree: (ws) => byWorkspace(ws, () => 'terminal' as const),
  activeTabIdByWorktree: (ws) => byWorkspace(ws, tab),
  tabListChangedAtByWorktree: (ws) => byWorkspace(ws, () => NOW),
  browserTabsByWorktree: (ws) =>
    byWorkspace(ws, (w) => [
      {
        id: `${w.n}-bw`,
        worktreeId: w.id,
        url: 'https://example.com/',
        title: 'Example',
        loading: false,
        faviconUrl: null,
        canGoBack: false,
        canGoForward: false,
        loadError: null,
        createdAt: NOW
      }
    ]),
  clientHostedBrowserPagesByWorktree: (ws) =>
    byWorkspace(ws, (w) => [
      {
        v: 1,
        browserPageId: `${w.n}-page`,
        workspaceId: `${w.n}-bw`,
        browserProfileId: 'default',
        url: 'https://example.com/',
        title: 'Example',
        pairedDeviceId: 'device-1',
        savedAt: NOW
      }
    ]),
  unifiedTabs: (ws) =>
    byWorkspace(ws, (w) => [
      {
        id: tab(w),
        entityId: tab(w),
        groupId: `${w.n}-group`,
        worktreeId: w.id,
        contentType: 'terminal' as const,
        label: 'Terminal 1',
        customLabel: null,
        color: null,
        sortOrder: 0,
        createdAt: NOW
      }
    ]),
  tabGroups: (ws) =>
    byWorkspace(ws, (w) => [
      { id: `${w.n}-group`, worktreeId: w.id, activeTabId: tab(w), tabOrder: [tab(w)] }
    ]),
  tabGroupLayouts: (ws) =>
    byWorkspace(ws, (w) => ({ type: 'leaf' as const, groupId: `${w.n}-group` })),
  activeGroupIdByWorktree: (ws) => byWorkspace(ws, (w) => `${w.n}-group`),
  lastVisitedAtByWorktreeId: (ws) => ({
    ...byWorkspace(ws, () => NOW),
    ...by(
      ws,
      (w) => `local|${w.id}`,
      () => NOW
    )
  }),
  defaultTerminalTabsAppliedByWorktreeId: (ws) => byWorkspace(ws, () => true as const),
  activeWorktreeIdsOnShutdown: (ws) => ws.map((w) => w.id),
  terminalLayoutsByTabId: (ws) =>
    by(ws, tab, (w) => ({
      root: { type: 'leaf' as const, leafId: leaf(w) },
      activeLeafId: leaf(w),
      expandedLeafId: null
    })),
  localOnlyScrollbackByTabId: (ws) => by(ws, tab, (w) => ({ [leaf(w)]: 'scrollback' })),
  remoteSessionIdsByTabId: (ws) => by(ws, tab, (w) => `${w.n}-session`),
  desktopRelayOwnerByTabId: () => ({}),
  desktopRelayAdoptionVersion: () => undefined,
  browserPagesByWorkspace: (ws) =>
    by(
      ws,
      (w) => `${w.n}-bw`,
      (w) => [
        {
          id: `${w.n}-bw-page`,
          workspaceId: `${w.n}-bw`,
          worktreeId: w.id,
          url: 'https://example.com/',
          title: 'Example',
          loading: false,
          faviconUrl: null,
          canGoBack: false,
          canGoForward: false,
          loadError: null,
          createdAt: NOW
        }
      ]
    ),
  markdownFrontmatterVisible: (ws) =>
    Object.fromEntries(
      ws.flatMap((w) =>
        w === VIEWED
          ? [
              [ownedEditorFileId(file(OWN), w.id, w.env), false],
              [file(w), false]
            ]
          : [[file(w), false]]
      )
    ),
  sleepingAgentSessionsByPaneKey: (ws) =>
    by(ws, pane, (w) => ({
      paneKey: pane(w),
      tabId: tab(w),
      worktreeId: w.id,
      agent: 'claude' as const,
      providerSession: { key: 'session_id' as const, id: `${w.n}-provider` },
      prompt: 'fix it',
      state: 'done' as const,
      capturedAt: NOW,
      updatedAt: NOW
    })),
  terminalPtyIncarnationsByPaneKey: (ws) => by(ws, pane, (w) => `${w.n}-incarnation`),
  terminalTopologyRevisionByRepoId: () => undefined,
  terminalSurfaceTombstonesByPaneKey: (ws) =>
    by(
      ws,
      (w) => `${w.n}-closed:${leaf(w)}`,
      (w) => ({
        worktreeId: w.id,
        parentTabId: `${w.n}-closed`,
        leafId: leaf(w),
        ptyId: `${w.n}-pty`,
        incarnationId: `${w.n}-incarnation`,
        retiredAt: NOW
      })
    ),
  closedTerminalTabTombstonesByTabId: (ws) =>
    by(
      ws,
      (w) => `${w.n}-closed`,
      (w) => ({ closedAt: NOW, worktreeId: w.id })
    ),
  closedTerminalPanesByPaneKey: (ws) =>
    by(
      ws,
      (w) => `${w.n}-closed:${leaf(w)}`,
      (w) => ({ ptyId: `${w.n}-pty`, incarnationId: `${w.n}-inc`, worktreeId: w.id, closedAt: NOW })
    ),
  pendingParkedScrollbackByPaneKey: (ws) =>
    by(ws, pane, (w) => ({ ptyId: `${w.n}-pty`, providerSeeded: true }))
}

function sessionOf(ws: readonly Workspace[]): WorkspaceSessionState {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FIELDS builds every field of WorkspaceSessionState.
  return Object.fromEntries(
    Object.entries(FIELDS).map(([field, build]) => [field, build(ws)])
  ) as WorkspaceSessionState
}

/** The owner's own session, and the same with a viewed teammate's workspace in every field. */
const ownSave = () => sessionOf([OWN])
const viewSave = () => sessionOf([OWN, VIEWED])

const NAMES_VIEW = /person(?::|%3A)|teammate-view(?::|%3A)/i
const PAIRED_HOST: ExecutionHostId = 'runtime:env-1'

function toEntriesPatch(save: WorkspaceSessionState): WorkspaceSessionEntriesPatch {
  const fields: WorkspaceSessionPatch = {}
  const entries: WorkspaceSessionEntriesPatch['entries'] = {}
  for (const [field, value] of Object.entries(save)) {
    if (isWorkspaceSessionRecord(value)) {
      Reflect.set(entries, field, { set: value, remove: [] })
    } else {
      Reflect.set(fields, field, value)
    }
  }
  return { fields, entries }
}

function freshStore(): Store {
  const store = createStore()
  store.setWorkspaceSession(ownSave(), 'local')
  return store
}

/** What `local` holds after a write by `path`, for the owner's save and for one naming a view. */
async function savedBy(path: (store: Store, save: WorkspaceSessionState) => unknown) {
  const results: WorkspaceSessionState[] = []
  for (const save of [ownSave(), viewSave()]) {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
    const store = freshStore()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no unfenced main-owned save reads the runtime with the layout owner off.
    registerSessionHandlers(store, {} as OrcaRuntimeService)
    await path(store, save)
    results.push(structuredClone(store.getWorkspaceSession('local')))
  }
  return { own: results[0]!, viewed: results[1]! }
}

const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-window-session-write-'))
})

afterEach(async () => {
  await closeTestStores()
  handlers.clear()
  rmSync(testState.dir, { recursive: true, force: true })
  vi.useRealTimers()
})

describe('a window save', () => {
  it('is kept as sent when it names no teammate workspace', () => {
    const save = ownSave()
    expect(withoutTeammateWorkspaces(save, ownSave())).toBe(save)
    // Precondition for every case below: every field a workspace's entries live in holds the view's.
    const own = new Map(Object.entries(ownSave()))
    const ownership = new Map(Object.entries(WORKSPACE_SESSION_FIELD_OWNERSHIP))
    for (const [field, value] of Object.entries(viewSave())) {
      if (ownership.get(field) !== 'hostPrivate' && ownership.get(field) !== 'global') {
        expect(value, field).not.toEqual(own.get(field))
      }
    }
  })

  it.each([
    ['session:set', (_store: Store, save: WorkspaceSessionState) => invoke('session:set', save)],
    [
      'session:patch',
      (_store: Store, save: WorkspaceSessionState) => invoke('session:patch', save)
    ],
    [
      'session:patch-entries',
      (_store: Store, save: WorkspaceSessionState) => {
        const patch = toEntriesPatch(save)
        expect(Object.keys(patch.entries).length).toBeGreaterThan(0)
        return invoke('session:patch-entries', patch)
      }
    ],
    [
      'the shutdown checkpoint',
      (store: Store, save: WorkspaceSessionState) =>
        createRendererShutdownCheckpointService(store).stage({
          sessions: [{ state: save }],
          ui: {}
        })
    ]
  ])('by %s saves exactly what the owner alone would, keeping no view key', async (_, path) => {
    const { own, viewed } = await savedBy(path)
    expect(JSON.stringify(viewed)).not.toMatch(NAMES_VIEW)
    expect(viewed).toEqual(own)
    // The owner's focus stands: the save named the view as active.
    expect(viewed.activeWorktreeId).toBe(OWN.id)
  })

  it('reports dropped view keys in session:patch-entries normalizedEntries and drops orphaned owned editor file IDs', async () => {
    const ownedViewFileId = ownedEditorFileId(file(OWN), VIEW, VIEWED.env)
    let viewResult: unknown
    const { own, viewed } = await savedBy(async (_store, save) => {
      const result = await invoke('session:patch-entries', toEntriesPatch(save))
      if (save.activeWorktreeId === VIEW) {
        viewResult = result
      }
    })
    const normalizedEntries =
      isWorkspaceSessionRecord(viewResult) && isWorkspaceSessionRecord(viewResult.normalizedEntries)
        ? viewResult.normalizedEntries
        : undefined
    expect(normalizedEntries?.tabsByWorktree).toContain(VIEW)
    expect(normalizedEntries?.lastVisitedAtByWorktreeId).toContain(`local|${VIEW}`)
    expect(normalizedEntries?.sleepingAgentSessionsByPaneKey).toContain(pane(VIEWED))
    expect(normalizedEntries?.markdownFrontmatterVisible).toContain(ownedViewFileId)
    expect(viewed).toEqual(own)

    // Orphaned owned editor file ID without any openFilesByWorktree row still drops on patch.
    const store = freshStore()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no unfenced main-owned save reads the runtime with the layout owner off.
    registerSessionHandlers(store, {} as OrcaRuntimeService)
    await invoke('session:patch-entries', {
      fields: {},
      entries: {
        markdownFrontmatterVisible: {
          set: { [file(OWN)]: false, [ownedViewFileId]: false },
          remove: []
        }
      }
    })
    expect(store.getWorkspaceSession('local').markdownFrontmatterVisible).toEqual({
      [file(OWN)]: false
    })
  })

  it('keeps owner markdownFrontmatterVisible when owner and viewed workspace share a legacy filePath without runtimeEnvironmentId', async () => {
    const sharedPath = '/shared/notes.md'
    const ownFile = {
      filePath: sharedPath,
      relativePath: 'notes.md',
      worktreeId: OWN.id,
      language: 'markdown'
    }
    const viewFile = {
      filePath: sharedPath,
      relativePath: 'notes.md',
      worktreeId: VIEW,
      language: 'markdown'
    }
    for (const openFilesByWorktree of [
      { [OWN.id]: [ownFile], [VIEW]: [viewFile] },
      { [VIEW]: [viewFile], [OWN.id]: [ownFile] }
    ]) {
      const save: WorkspaceSessionState = {
        ...ownSave(),
        openFilesByWorktree,
        markdownFrontmatterVisible: { [sharedPath]: false }
      }
      expect(withoutTeammateWorkspaces(save).markdownFrontmatterVisible).toEqual({
        [sharedPath]: false
      })
      await closeTestStores()
      rmSync(testState.dir, { recursive: true, force: true })
      writeDataFile({ ...getDefaultPersistedState(testState.dir), workspaceSession: save })
      expect(createStore().getWorkspaceSession('local').markdownFrontmatterVisible).toEqual({
        [sharedPath]: false
      })
    }
  })

  it('keeps legitimate owner focus when only activeTabId names a view tab, on load and on save', async () => {
    const ownerFocusSave: WorkspaceSessionState = {
      ...viewSave(),
      activeRepoId: 'repo-1',
      activeWorktreeId: 'repo-1::main',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: canonical worktree workspace key.
      activeWorkspaceKey: 'worktree:repo-1::main' as WorkspaceKey,
      activeWorkspaceExecutionHostId: 'local',
      activeTabId: tab(VIEWED),
      activeTabIdByWorktree: { 'repo-1::main': 'owner-tab-1', [VIEW]: tab(VIEWED) }
    }
    // Load path (stored === undefined): preserves owner focus and falls back activeTabId to that workspace's tab.
    writeDataFile({
      ...getDefaultPersistedState(testState.dir),
      repos: [
        {
          id: 'repo-1',
          path: testState.dir,
          displayName: 'Repo 1',
          badgeColor: '#000',
          addedAt: NOW
        }
      ],
      workspaceSession: ownerFocusSave
    })
    const loaded = createStore().getWorkspaceSession('local')
    expect(loaded.activeRepoId).toBe('repo-1')
    expect(loaded.activeWorktreeId).toBe('repo-1::main')
    expect(loaded.activeWorkspaceKey).toBe('worktree:repo-1::main')
    expect(loaded.activeWorkspaceExecutionHostId).toBe('local')
    expect(loaded.activeTabId).toBe('owner-tab-1')

    // Load path with no activeTabIdByWorktree entry: still preserves owner workspace focus and clears only activeTabId.
    const withoutTabPick = withoutTeammateWorkspaces({
      ...ownerFocusSave,
      activeTabIdByWorktree: { [VIEW]: tab(VIEWED) }
    })
    expect(withoutTabPick.activeRepoId).toBe('repo-1')
    expect(withoutTabPick.activeWorktreeId).toBe('repo-1::main')
    expect(withoutTabPick.activeWorkspaceKey).toBe('worktree:repo-1::main')
    expect(withoutTabPick.activeTabId).toBeNull()

    // Save path moving to a new owner workspace while activeTabId still names a view tab: does not revert to stored.
    const storedOld: WorkspaceSessionState = {
      ...ownSave(),
      activeRepoId: 'repo-old',
      activeWorktreeId: 'repo-old::main',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: canonical worktree workspace key.
      activeWorkspaceKey: 'worktree:repo-old::main' as WorkspaceKey,
      activeTabId: 'old-tab'
    }
    const saved = withoutTeammateWorkspaces(ownerFocusSave, storedOld)
    expect(saved.activeRepoId).toBe('repo-1')
    expect(saved.activeWorktreeId).toBe('repo-1::main')
    expect(saved.activeWorkspaceKey).toBe('worktree:repo-1::main')
    expect(saved.activeTabId).toBe('owner-tab-1')
  })

  it('saves and loads a paired-server partition byte-identically', async () => {
    const pairedSave: WorkspaceSessionState = {
      ...ownSave(),
      desktopRelayOwnerByTabId: undefined,
      terminalSurfaceTombstonesByPaneKey: {},
      terminalTopologyRevisionByRepoId: {}
    }
    expect(windowSessionWrite(PAIRED_HOST, pairedSave, pairedSave)).toBe(pairedSave)

    const baselineStore = freshStore()
    baselineStore.setWorkspaceSession(pairedSave, PAIRED_HOST)
    const directSet = JSON.stringify(baselineStore.getWorkspaceSession(PAIRED_HOST))
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })

    const store = freshStore()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no unfenced main-owned save reads the runtime with the layout owner off.
    registerSessionHandlers(store, {} as OrcaRuntimeService)
    await invoke('session:set', pairedSave, PAIRED_HOST)
    const afterSet = JSON.stringify(store.getWorkspaceSession(PAIRED_HOST))
    expect(afterSet).toBe(directSet)
    expect(store.getWorkspaceSession(PAIRED_HOST).tabsByWorktree[OWN.id]).toHaveLength(1)
    await invoke('session:patch', pairedSave, PAIRED_HOST)
    expect(JSON.stringify(store.getWorkspaceSession(PAIRED_HOST))).toBe(afterSet)
    await invoke('session:patch-entries', toEntriesPatch(pairedSave), PAIRED_HOST)
    expect(JSON.stringify(store.getWorkspaceSession(PAIRED_HOST))).toBe(afterSet)
    createRendererShutdownCheckpointService(store).stage({
      sessions: [{ state: pairedSave, hostId: PAIRED_HOST }],
      ui: {}
    })
    expect(JSON.stringify(store.getWorkspaceSession(PAIRED_HOST))).toBe(afterSet)

    // Loading disk data with paired-server partition is byte-identical even when local has legacy view leaks.
    const loadedPaired: string[] = []
    for (const localSession of [ownSave(), viewSave()]) {
      await closeTestStores()
      rmSync(testState.dir, { recursive: true, force: true })
      writeDataFile({
        ...getDefaultPersistedState(testState.dir),
        workspaceSession: localSession,
        workspaceSessionsByHostId: { [PAIRED_HOST]: pairedSave }
      })
      const reloaded = createStore()
      loadedPaired.push(JSON.stringify(reloaded.getWorkspaceSession(PAIRED_HOST)))
    }
    expect(loadedPaired[1]).toBe(loadedPaired[0])
    expect(JSON.parse(loadedPaired[0]!)).toMatchObject(JSON.parse(afterSet))
  })

  it("never writes the teammates' partition, through the shutdown checkpoint too", async () => {
    const store = freshStore()
    const team = structuredClone(store.getWorkspaceSession(TEAM))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every write here is refused before the runtime is read.
    registerSessionHandlers(store, {} as OrcaRuntimeService)
    expect(await invoke('session:set', viewSave(), TEAM)).toEqual({ status: 'skipped' })
    createRendererShutdownCheckpointService(store).stage({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the unload IPC is untyped; a window can name any partition.
      sessions: [{ state: ownSave(), hostId: TEAM as ExecutionHostId }],
      ui: {}
    })
    expect(store.getWorkspaceSession(TEAM)).toEqual(team)
  })
})

describe('loading an older build’s local session', () => {
  it('drops every view entry once and saves it clean; a clean one loads unchanged', async () => {
    const loaded: WorkspaceSessionState[] = []
    for (const save of [ownSave(), viewSave()]) {
      await closeTestStores()
      rmSync(testState.dir, { recursive: true, force: true })
      writeDataFile({ ...getDefaultPersistedState(testState.dir), workspaceSession: save })
      const store = createStore()
      loaded.push(structuredClone(store.getWorkspaceSession('local')))
      store.flush()
      await closeTestStores()
      // Saved clean: the next start reads no view entry from disk either.
      expect(JSON.stringify(createStore().getWorkspaceSession('local'))).not.toMatch(NAMES_VIEW)
    }
    const [own, viewed] = loaded
    expect(own?.tabsByWorktree[OWN.id]).toHaveLength(1)
    // With no earlier save to keep, a view left active opens its Home, as hydration does. Its key
    // was never a saved workspace key, so the load's salvage drops it first.
    const { activeWorkspaceKey: _ownKey, ...ownRest } = own ?? ownSave()
    expect(viewed).toEqual({ ...ownRest, activeWorktreeId: 'folder:home-1', activeTabId: null })
  })

  it('cleans g16 leaked teammate-view hostId, remote:teammate-view tab, and activity mark seed on load while preserving valid data', async () => {
    const shareEnvId = '359e6958-062e-434e-ac1b-9f7932b2cea4'
    const shareHostId: ExecutionHostId = `runtime:${shareEnvId}`
    const ownerView = personWorkspaceKey({
      folderWorkspaceId: '555ad402-d19d-41c0-8bd5-f440de57d16b',
      botId: '9fbd989a-06f0-4dd0-a884-7a6671536276',
      accountId: OWNER_VIEW_ACCOUNT
    })
    const ownerViewEnv = teammateViewOwner(ownerView)
    const ownerViewHostId = teammateViewHostId(ownerView)
    const ghostRepoId = '32a0226d-9f33-42e8-8b7b-24867dea06d4'
    const ghostWorktreeId = `${ghostRepoId}::/Users/jinwoo/orca/workspaces/orca/pencilfish-1572`
    const leakedTabId = 'web-terminal-27fc86c9-b8e8-4bf8-96fc-ef44e2df486a'
    const leakedLeafId = '00000000-0000-4000-8000-000000000099'
    const leakedPtyId = toRemoteRuntimePtyId(
      'term_8d59942e-8c2f-4092-8568-0cd59c7caac8',
      ownerViewEnv
    )
    const realHomeId = 'folder:555ad402-d19d-41c0-8bd5-f440de57d16b'
    const realHomeTabId = 'web-terminal-home-real'
    const realHomePtyId = toRemoteRuntimePtyId('term_home-real', shareEnvId)
    const leakedSeed = `host:${ownerViewEnv}`
    const validSeed = `host:${shareEnvId}`

    const defaults = getDefaultPersistedState(testState.dir)
    const leakedLocalSession: WorkspaceSessionState = {
      ...ownSave(),
      activeRepoId: ghostRepoId,
      activeWorktreeId: ghostWorktreeId,
      activeTabId: leakedTabId,
      activeWorkspaceExecutionHostId: ownerViewHostId
    }
    const leakedSharedPartition: WorkspaceSessionState = {
      ...defaults.workspaceSession,
      activeRepoId: ghostRepoId,
      activeWorktreeId: ghostWorktreeId,
      activeTabId: leakedTabId,
      activeWorkspaceExecutionHostId: ownerViewHostId,
      tabsByWorktree: {
        [realHomeId]: [
          {
            id: realHomeTabId,
            ptyId: realHomePtyId,
            worktreeId: realHomeId,
            title: 'Home Terminal',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: NOW
          }
        ],
        [ghostWorktreeId]: [
          {
            id: leakedTabId,
            ptyId: leakedPtyId,
            worktreeId: ghostWorktreeId,
            title: 'Ghost Owner Terminal',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: NOW
          }
        ]
      },
      unifiedTabs: {
        [realHomeId]: [
          {
            id: realHomeTabId,
            entityId: realHomeTabId,
            groupId: 'home-group',
            worktreeId: realHomeId,
            contentType: 'terminal',
            label: 'Home Terminal',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: NOW
          }
        ],
        [ghostWorktreeId]: [
          {
            id: leakedTabId,
            entityId: leakedTabId,
            groupId: 'ghost-group',
            worktreeId: ghostWorktreeId,
            contentType: 'terminal',
            label: 'Ghost Owner Terminal',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: NOW
          }
        ]
      },
      tabGroups: {
        [realHomeId]: [
          {
            id: 'home-group',
            worktreeId: realHomeId,
            activeTabId: realHomeTabId,
            tabOrder: [realHomeTabId]
          }
        ],
        [ghostWorktreeId]: [
          {
            id: 'ghost-group',
            worktreeId: ghostWorktreeId,
            activeTabId: leakedTabId,
            tabOrder: [leakedTabId]
          }
        ]
      },
      activeTabIdByWorktree: {
        [realHomeId]: realHomeTabId,
        [ghostWorktreeId]: leakedTabId
      },
      terminalLayoutsByTabId: {
        [realHomeTabId]: {
          root: { type: 'leaf', leafId: leaf(OWN) },
          activeLeafId: leaf(OWN),
          expandedLeafId: null,
          ptyIdsByLeafId: { [leaf(OWN)]: realHomePtyId }
        },
        [leakedTabId]: {
          root: { type: 'leaf', leafId: leakedLeafId },
          activeLeafId: leakedLeafId,
          expandedLeafId: null,
          ptyIdsByLeafId: { [leakedLeafId]: leakedPtyId }
        }
      }
    }

    // Also verify a live write never persists a leaked teammate-view hostId or remote:teammate-view tab,
    // even when activeWorktreeId is a normal git worktree id rather than a person: key.
    expect(windowSessionWrite(ownerViewHostId, leakedLocalSession)).toBeNull()
    const cleanedWrite = windowSessionWrite(shareHostId, leakedSharedPartition)
    expect(cleanedWrite).not.toBeNull()
    expect(cleanedWrite?.activeWorkspaceExecutionHostId).toBeNull()
    expect(cleanedWrite?.activeTabId).toBeNull()
    expect(cleanedWrite?.tabsByWorktree?.[ghostWorktreeId]).toBeUndefined()
    expect(cleanedWrite?.unifiedTabs?.[ghostWorktreeId]).toBeUndefined()
    expect(cleanedWrite?.terminalLayoutsByTabId?.[leakedTabId]).toBeUndefined()
    expect(cleanedWrite?.tabsByWorktree?.[realHomeId]?.map((t) => t.id)).toEqual([realHomeTabId])

    // Persist the exact leaked g16 profile-state data and reload through the real Store.
    const teamHomesPartition = viewSave()
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
    writeDataFile({
      ...defaults,
      ui: {
        ...defaults.ui,
        activityMarkSeeds: [validSeed, leakedSeed]
      },
      workspaceSession: leakedLocalSession,
      workspaceSessionsByHostId: {
        [shareHostId]: leakedSharedPartition,
        [ownerViewHostId]: leakedSharedPartition,
        [TEAM]: teamHomesPartition
      }
    })

    const store = createStore()
    const loadedUi = store.getUI()
    expect(loadedUi.activityMarkSeeds).toEqual([validSeed])

    const loadedLocal = store.getWorkspaceSession('local')
    expect(loadedLocal.activeWorkspaceExecutionHostId).toBeNull()
    expect(loadedLocal.activeTabId).toBeNull()
    expect(loadedLocal.activeRepoId).toBeNull()
    expect(loadedLocal.tabsByWorktree[OWN.id]).toHaveLength(1)

    const loadedShared = store.getWorkspaceSession(shareHostId)
    expect(loadedShared.activeWorkspaceExecutionHostId).toBeNull()
    expect(loadedShared.activeTabId).toBeNull()
    expect(loadedShared.tabsByWorktree[ghostWorktreeId]).toBeUndefined()
    expect(loadedShared.unifiedTabs?.[ghostWorktreeId]).toBeUndefined()
    expect(loadedShared.tabGroups?.[ghostWorktreeId]).toBeUndefined()
    expect(loadedShared.activeTabIdByWorktree?.[ghostWorktreeId]).toBeUndefined()
    expect(loadedShared.terminalLayoutsByTabId[leakedTabId]).toBeUndefined()
    expect(loadedShared.tabsByWorktree[realHomeId]?.map((t) => t.id)).toEqual([realHomeTabId])
    expect(loadedShared.terminalLayoutsByTabId[realHomeTabId]).toBeDefined()

    // Leaked teammate-view partition is dropped; legitimate team:homes partition stays intact.
    expect(store.getWorkspaceSessionHostIds()).not.toContain(ownerViewHostId)
    expect(store.getWorkspaceSession(TEAM).tabsByWorktree[VIEW]).toHaveLength(1)

    // Saved clean: a second launch reads no teammate-view leak from disk.
    store.flush()
    await closeTestStores()
    const reloaded = createStore()
    expect(reloaded.getUI().activityMarkSeeds).toEqual([validSeed])
    expect(JSON.stringify(reloaded.getWorkspaceSession('local'))).not.toContain('teammate-view')
    expect(JSON.stringify(reloaded.getWorkspaceSession(shareHostId))).not.toContain('teammate-view')
    expect(reloaded.getWorkspaceSessionHostIds()).not.toContain(ownerViewHostId)
  })
})
