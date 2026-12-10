// PR 4 follow-up tests: R4-1 (pending-handover overlay merge & freeze confirmation),
// R4-2 (main-only migration marker), Nit 1 (paneTrees structural updates, bindings skipped),
// and Nit 2 (overlay trim when workspaces are deleted).

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../shared/orca-profiles/constants'
import { workspaceIdentityOf } from '../../../shared/window-ownership/window-claims'
import {
  LAYOUT_INTENTS_RUNTIME_CAPABILITY,
  LAYOUT_REMOTE_CLIENT_CAPABILITY
} from '../../../shared/workspace-layout/published-layout/layout-intents-capability'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { pureClientDraftTabKey } from '../../../shared/workspace-session/pure-client-desktop-overlay'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME } from './remote-server-desktop-overlay-store'
import { RemoteServerLayoutManager } from './remote-server-layout-client'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() }
}))
vi.mock('../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const ENV_ID = 'env-followup-4'
const HOST_ID = toRuntimeExecutionHostId(ENV_ID)
const WS_1 = 'repo-1::/srv/ws-1'
const WS_2 = 'repo-1::/srv/ws-2'
const WS_3 = 'repo-1::/srv/ws-3'
const LEAF_1 = '11111111-1111-4111-8111-111111111111'
const LEAF_2 = '22222222-2222-4222-8222-222222222222'

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-pr4-followup-'))
  tempDirs.push(dir)
  return dir
}

function makeWorkspace(
  worktreeId: string,
  title: string,
  browserId?: string
): PublishedWorkspaceLayout {
  const brId = browserId ?? `br-${worktreeId}`
  return {
    worktreeId,
    groups: [{ id: 'grp-1', tabIds: [`tab-${worktreeId}`, `ed-${worktreeId}`, brId] }],
    tabs: [
      {
        id: `tab-${worktreeId}`,
        kind: 'terminal',
        entityId: `term-${worktreeId}`,
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        createdAt: 100,
        customTitle: title,
        color: null,
        terminal: {
          root: { type: 'leaf', leafId: LEAF_1 },
          panes: [{ leafId: LEAF_1 }]
        }
      },
      {
        id: `ed-${worktreeId}`,
        kind: 'editor',
        entityId: `/srv/${worktreeId}/README.md`,
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        createdAt: 101,
        customTitle: null,
        color: null,
        editorView: {
          view: { mode: 'edit' },
          file: {
            filePath: `/srv/${worktreeId}/README.md`,
            relativePath: 'README.md',
            worktreeId,
            language: 'markdown'
          }
        }
      },
      {
        id: brId,
        kind: 'browser',
        entityId: brId,
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        createdAt: 102,
        customTitle: 'Browser',
        color: null
      }
    ],
    editorFiles: [
      { filePath: `/srv/${worktreeId}/README.md`, relativePath: 'README.md', language: 'markdown' }
    ],
    browserTabs: [{ id: brId, label: 'Browser', pageIds: ['p-1'], createdAt: 102 }]
  }
}

function createConnectedManager(
  dir: string,
  hooks?: Parameters<RemoteServerLayoutManager['partitions']['initialize']>[1],
  onApply?: (
    command: { readonly type: string },
    options?: { readonly durable?: boolean }
  ) => Promise<{ ok: true; result: Record<string, unknown>; frameSeq?: number } | null>
) {
  const manager = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
  manager.partitions.initialize(dir, hooks)
  const emitter: { send: ((frame: unknown) => void) | null } = { send: null }
  const detach = manager.attachTransport({
    onStatusChanged: () => () => {},
    getInitialStatuses: () => [],
    getStatus: () => null,
    subscribeLayout: async (_envId, callbacks) => {
      emitter.send = (frame) =>
        callbacks.onResponse({
          id: 'sub',
          ok: true,
          result: frame,
          _meta: { runtimeId: 'rt-1' }
        })
      return {
        close: () => {
          emitter.send = null
        }
      }
    },
    applyLayout: async (_envId, command, options) => (onApply ? onApply(command, options) : null)
  })
  manager.handleStatus({
    environmentId: ENV_ID,
    pairingRevision: 1,
    sequence: 1,
    checkedAt: 1,
    verification: 'verified',
    transport: 'ready',
    status: {
      runtimeId: 'rt-1',
      capabilities: [LAYOUT_INTENTS_RUNTIME_CAPABILITY, LAYOUT_REMOTE_CLIENT_CAPABILITY],
      rendererGraphEpoch: 0,
      graphStatus: 'ready',
      authoritativeWindowId: 1,
      liveTabCount: 0,
      liveLeafCount: 0
    }
  })
  return { manager, emitter, detach }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('PR 4 follow-up fixes (R4-1, R4-2, paneTrees delta, deleted workspace overlay trim)', () => {
  it('R4-1: returns false until all live windows settle, notifies onFreezeChanged on promotion, and merges pending overlay drafts on relaunch even before lastSeen exists', async () => {
    const dir = makeTempDir()
    const freezeEvents: [string, boolean][] = []
    const storedSession: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      openFilesByWorktree: {
        [WS_1]: [
          {
            filePath: `/srv/${WS_1}/README.md`,
            relativePath: 'README.md',
            worktreeId: WS_1,
            language: 'markdown',
            runtimeEnvironmentId: ENV_ID
          }
        ]
      }
    }
    const { manager, emitter, detach } = createConnectedManager(dir, {
      getLiveWindowKeys: () => ['main', 'win-popout'],
      readStoredSession: () => storedSession,
      onFreezeChanged: (envId, frozen) => freezeEvents.push([envId, frozen])
    })
    await manager.partitions.ready()
    emitter.send?.({
      type: 'snapshot',
      epoch: 'ep-r41',
      seq: 1,
      workspaces: [{ key: WS_1, layout: makeWorkspace(WS_1, 'WS1') }]
    })

    // main settles while win-popout is still pending -> returns false and does not broadcast freeze yet.
    expect(manager.setHandoverSettled(ENV_ID, true, storedSession, 'main')).toBe(false)
    expect(freezeEvents).toEqual([])
    expect(manager.isRuntimePartitionFrozen(HOST_ID)).toBe(false)

    // If an overlay draft arrived before lastSeen was written, quitting & relaunching still preserves it!
    const key1 = pureClientDraftTabKey(WS_1, `/srv/${WS_1}/README.md`)
    manager.partitions.applyDesktopOverlayPatch(ENV_ID, 'main', {
      draftsSet: {
        [key1]: {
          filePath: `/srv/${WS_1}/README.md`,
          relativePath: 'README.md',
          worktreeId: WS_1,
          language: 'markdown',
          runtimeEnvironmentId: ENV_ID,
          dirtyDraftContent: 'typed while sibling pending'
        }
      }
    })
    manager.dispose()
    detach?.()

    const restarted = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
    restarted.partitions.initialize(dir, { readStoredSession: () => storedSession })
    await restarted.partitions.ready()
    const readOnRelaunch = restarted.partitions.readLastSeenSession(HOST_ID, storedSession)
    expect(readOnRelaunch?.openFilesByWorktree?.[WS_1]?.[0]?.dirtyDraftContent).toBe(
      'typed while sibling pending'
    )
    restarted.dispose()

    // When win-popout also settles, setHandoverSettled returns true and broadcasts onFreezeChanged(true).
    const promoted = createConnectedManager(makeTempDir(), {
      getLiveWindowKeys: () => ['main', 'win-popout'],
      onFreezeChanged: (envId, frozen) => freezeEvents.push([envId, frozen])
    })
    await promoted.manager.partitions.ready()
    expect(promoted.manager.setHandoverSettled(ENV_ID, true, null, 'main')).toBe(false)
    expect(promoted.manager.setHandoverSettled(ENV_ID, true, null, 'win-popout')).toBe(true)
    expect(freezeEvents).toEqual([[ENV_ID, true]])
    promoted.manager.dispose()
    promoted.detach?.()
  })

  it('R4-2: keeps migration marker unset on pre-freeze overlay patches so stored drafts still migrate once main freezes', async () => {
    const dir = makeTempDir()
    const fileA = `/srv/${WS_1}/a.md`
    const fileB = `/srv/${WS_1}/b.md`
    const keyA = pureClientDraftTabKey(WS_1, fileA)
    const keyB = pureClientDraftTabKey(WS_1, fileB)
    const storedWithPreHandoverDraft: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      openFilesByWorktree: {
        [WS_1]: [
          {
            filePath: fileB,
            relativePath: 'b.md',
            worktreeId: WS_1,
            language: 'markdown',
            runtimeEnvironmentId: ENV_ID,
            dirtyDraftContent: 'pre-handover draft in fileB'
          }
        ]
      }
    }
    const { manager, emitter, detach } = createConnectedManager(dir, {
      getLiveWindowKeys: () => ['main', 'win-popout'],
      readStoredSession: () => storedWithPreHandoverDraft
    })
    await manager.partitions.ready()
    emitter.send?.({
      type: 'snapshot',
      epoch: 'ep-r42',
      seq: 1,
      workspaces: [{ key: WS_1, layout: makeWorkspace(WS_1, 'WS1') }]
    })

    // main settles first (not frozen yet) and sends an overlay patch for fileA.
    expect(manager.setHandoverSettled(ENV_ID, true, storedWithPreHandoverDraft, 'main')).toBe(false)
    manager.partitions.applyDesktopOverlayPatch(ENV_ID, 'main', {
      draftsSet: {
        [keyA]: {
          filePath: fileA,
          relativePath: 'a.md',
          worktreeId: WS_1,
          language: 'markdown',
          runtimeEnvironmentId: ENV_ID,
          dirtyDraftContent: 'draft in fileA'
        }
      }
    })

    // Now win-popout settles -> main promotes to frozen and MUST still migrate fileB from storedSession!
    expect(manager.setHandoverSettled(ENV_ID, true, storedWithPreHandoverDraft, 'win-popout')).toBe(
      true
    )
    const afterFreeze = manager.partitions.readLastSeenSession(HOST_ID, storedWithPreHandoverDraft)
    const draftsByPath = new Map(
      (afterFreeze?.openFilesByWorktree?.[WS_1] ?? []).map((f) => [f.filePath, f.dirtyDraftContent])
    )
    expect(draftsByPath.get(fileA)).toBe('draft in fileA')
    expect(draftsByPath.get(fileB)).toBe('pre-handover draft in fileB')

    // Saving fileB removes it; after reload, migration marker IS now set so stale fileB never returns.
    manager.partitions.applyDesktopOverlayPatch(ENV_ID, 'main', { draftsRemove: [keyB] })
    manager.dispose()
    detach?.()

    const reloaded = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
    reloaded.partitions.initialize(dir, { readStoredSession: () => storedWithPreHandoverDraft })
    await reloaded.partitions.ready()
    const afterReload = reloaded.partitions.readLastSeenSession(HOST_ID, storedWithPreHandoverDraft)
    const reloadedByPath = new Map(
      (afterReload?.openFilesByWorktree?.[WS_1] ?? []).map((f) => [f.filePath, f.dirtyDraftContent])
    )
    expect(reloadedByPath.get(fileA)).toBe('draft in fileA')
    expect(reloadedByPath.get(fileB)).toBeUndefined()
    reloaded.dispose()
  })

  it('updates the offline copy on paneTrees-only split deltas while still skipping pure bindings churn', async () => {
    const dir = makeTempDir()
    const { manager, emitter, detach } = createConnectedManager(dir)
    await manager.partitions.ready()
    emitter.send?.({
      type: 'snapshot',
      epoch: 'ep-split',
      seq: 1,
      workspaces: [{ key: WS_1, layout: makeWorkspace(WS_1, 'Split Test') }]
    })
    manager.setHandoverSettled(ENV_ID, true)

    // Pane-split-only records frame (no tabs change, only paneTrees).
    emitter.send?.({
      type: 'records',
      epoch: 'ep-split',
      seq: 2,
      workspaces: [
        {
          key: WS_1,
          change: 'records',
          paneTrees: {
            set: [
              {
                tabId: `tab-${WS_1}`,
                root: {
                  type: 'split',
                  direction: 'horizontal',
                  ratio: 0.5,
                  first: { type: 'leaf', leafId: LEAF_1 },
                  second: { type: 'leaf', leafId: LEAF_2 }
                },
                panes: [{ leafId: LEAF_1 }, { leafId: LEAF_2 }]
              }
            ]
          }
        }
      ]
    })

    const projected = manager.partitions.readLastSeenSession(HOST_ID)
    const termTab = projected?.tabsByWorktree?.[WS_1]?.[0]
    expect(termTab).toBeDefined()
    const tree = projected?.terminalLayoutsByTabId?.[termTab!.id]?.root
    expect(tree?.type).toBe('split')

    // Pure bindings-only records frame must NOT trigger a last-seen write.
    const stringifySpy = vi.spyOn(JSON, 'stringify')
    try {
      emitter.send?.({
        type: 'records',
        epoch: 'ep-split',
        seq: 3,
        workspaces: [
          {
            key: WS_1,
            change: 'records',
            bindings: {
              set: [{ tabId: `tab-${WS_1}`, leafId: LEAF_1, ptyId: 'pty-9', terminalHandle: 'h-9' }]
            }
          }
        ]
      })
      expect(stringifySpy).not.toHaveBeenCalled()
    } finally {
      stringifySpy.mockRestore()
      manager.dispose()
      detach?.()
    }
  })

  it('trims overlay drafts and local browser pages when workspaces are removed via delta or snapshot', async () => {
    const dir = makeTempDir()
    const { manager, emitter, detach } = createConnectedManager(dir)
    await manager.partitions.ready()
    emitter.send?.({
      type: 'snapshot',
      epoch: 'ep-trim',
      seq: 1,
      workspaces: [
        { key: WS_1, layout: makeWorkspace(WS_1, 'WS1', 'br-1') },
        { key: WS_2, layout: makeWorkspace(WS_2, 'WS2', 'br-2') },
        { key: WS_3, layout: makeWorkspace(WS_3, 'WS3', 'br-3') }
      ]
    })
    manager.setHandoverSettled(ENV_ID, true)

    const makeDraft = (ws: string) => ({
      filePath: `/srv/${ws}/README.md`,
      relativePath: 'README.md',
      worktreeId: ws,
      language: 'markdown',
      runtimeEnvironmentId: ENV_ID,
      dirtyDraftContent: `draft-${ws}`
    })
    const makePage = (ws: string, brId: string) => ({
      id: `p-${ws}`,
      workspaceId: brId,
      worktreeId: ws,
      url: `http://localhost/${ws}`,
      title: `Page ${ws}`,
      loading: false,
      faviconUrl: null,
      canGoBack: false,
      canGoForward: false,
      loadError: null,
      createdAt: 1,
      browserRuntimeEnvironmentId: null
    })

    manager.partitions.applyDesktopOverlayPatch(ENV_ID, 'main', {
      draftsSet: {
        [pureClientDraftTabKey(WS_1, `/srv/${WS_1}/README.md`)]: makeDraft(WS_1),
        [pureClientDraftTabKey(WS_2, `/srv/${WS_2}/README.md`)]: makeDraft(WS_2),
        [pureClientDraftTabKey(WS_3, `/srv/${WS_3}/README.md`)]: makeDraft(WS_3)
      },
      browserPagesSet: {
        'br-1': [makePage(WS_1, 'br-1')],
        'br-2': [makePage(WS_2, 'br-2')],
        'br-3': [makePage(WS_3, 'br-3')]
      }
    })

    // 1. Delta removal of WS_1 trims WS_1 overlay entries while preserving WS_2 and WS_3.
    emitter.send?.({
      type: 'records',
      epoch: 'ep-trim',
      seq: 2,
      workspaces: [{ key: WS_1, change: 'removed' }]
    })
    // 2. Full snapshot omitting WS_2 trims WS_2 overlay entries while preserving WS_3.
    emitter.send?.({
      type: 'snapshot',
      epoch: 'ep-trim-2',
      seq: 1,
      workspaces: [{ key: WS_3, layout: makeWorkspace(WS_3, 'WS3', 'br-3') }]
    })

    manager.dispose()
    detach?.()

    const overlayJson = readFileSync(join(dir, REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME), 'utf8')
    expect(overlayJson).not.toContain(`draft-${WS_1}`)
    expect(overlayJson).not.toContain('br-1')
    expect(overlayJson).not.toContain(`draft-${WS_2}`)
    expect(overlayJson).not.toContain('br-2')
    expect(overlayJson).toContain(`draft-${WS_3}`)
    expect(overlayJson).toContain('br-3')
  })

  it('marks ownership-port applyInCommit commands durable: true on the server while keeping direct applies non-durable', async () => {
    const dir = makeTempDir()
    const calls: { type: string; durable: boolean | undefined }[] = []
    const { manager, emitter, detach } = createConnectedManager(
      dir,
      undefined,
      async (command, options) => {
        calls.push({ type: command.type, durable: options?.durable })
        return { ok: true, result: { groupId: 'g-2' }, frameSeq: 1 }
      }
    )
    try {
      await manager.partitions.ready()
      emitter.send?.({
        type: 'snapshot',
        epoch: 'ep-durable',
        seq: 1,
        workspaces: [{ key: WS_1, layout: makeWorkspace(WS_1, 'WS1', 'br-1') }]
      })
      const ws1Identity = workspaceIdentityOf(HOST_ID, WS_1)
      const tabId = manager.readWorkspace(ws1Identity)?.tabs[0]?.id
      expect(tabId).toBeTruthy()
      const ownershipReply = await manager.applyInCommit(
        ws1Identity,
        {
          type: 'splitGroup',
          workspace: WS_1,
          tabId: tabId!,
          besideGroupId: 'g-1',
          direction: 'right'
        },
        () => true
      )
      expect(ownershipReply.ok).toBe(true)

      const directReply = await manager.applyDirect(ws1Identity, {
        type: 'splitGroup',
        workspace: WS_1,
        tabId: tabId!,
        besideGroupId: 'g-1',
        direction: 'right'
      })
      expect(directReply?.ok).toBe(true)

      expect(calls).toEqual([
        { type: 'splitGroup', durable: true },
        { type: 'splitGroup', durable: undefined }
      ])
    } finally {
      manager.dispose()
      detach?.()
    }
  })
})
