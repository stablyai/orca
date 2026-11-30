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
import { withoutTeammateWorkspaces } from './window-session-write'
import { getDefaultPersistedState } from '../../shared/orca-profiles/constants'
import { personWorkspaceKey } from '../../shared/workspace/identity/person-workspace-key'
import { teammateViewOwner } from '../../shared/workspace/identity/teammate-view-owner-name'
import type { ExecutionHostId } from '../../shared/execution-host/execution-host'
import type { WorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { TEAMMATE_HOMES_SESSION_PARTITION as TEAM } from '../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../shared/workspace-session/workspace-session-state-types'
import { WORKSPACE_SESSION_FIELD_OWNERSHIP } from '../../shared/workspace-session/workspace-session-host-field-ownership'

const VIEW = personWorkspaceKey({ folderWorkspaceId: 'home-1', botId: 'bot-1', accountId: 'mate' })
const NOW = Date.now()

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
    byWorkspace(ws, (w) => [
      { filePath: file(w), relativePath: 'notes.md', worktreeId: w.id, language: 'markdown' }
    ]),
  activeFileIdByWorktree: (ws) => byWorkspace(ws, file),
  activeBrowserTabIdByWorktree: (ws) => byWorkspace(ws, (w) => `${w.n}-bw`),
  activeTabTypeByWorktree: (ws) => byWorkspace(ws, () => 'terminal' as const),
  activeTabIdByWorktree: (ws) => byWorkspace(ws, tab),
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
  markdownFrontmatterVisible: (ws) => by(ws, file, () => true),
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
    by(ws, pane, (w) => ({
      worktreeId: w.id,
      parentTabId: tab(w),
      leafId: leaf(w),
      ptyId: `${w.n}-pty`,
      incarnationId: `${w.n}-incarnation`,
      retiredAt: NOW
    })),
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
    )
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

const NAMES_VIEW = /person:|teammate-view:/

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
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-window-session-write-'))
})

afterEach(async () => {
  await closeTestStores()
  handlers.clear()
  rmSync(testState.dir, { recursive: true, force: true })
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
      (_store: Store, save: WorkspaceSessionState) =>
        invoke('session:patch-entries', { fields: save, entries: {} })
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
})
