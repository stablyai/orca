import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../shared/orca-profiles/constants'
import {
  MAIN_WINDOW_KEY,
  projectIdentityOf,
  workspaceIdentityOf,
  type WindowClaim,
  type WindowOwnershipPayload
} from '../../../shared/window-ownership/window-claims'
import { editorFileKey } from '../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import type { WorkspaceLayoutStreamEvent } from '../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import type { Worktree } from '../../../shared/worktree/types'
import { WorkspaceLayoutStream } from '../terminal/surface/workspace-layout-stream'
import { runWithDraftWriteWindow } from '../terminal/surface/window-layout-editor-drafts'
import { WindowOwnershipService } from './window-ownership'
import type { WindowOwnershipPorts } from './window-ownership-ports'

const HOST = LOCAL_EXECUTION_HOST_ID
const REPO_A = 'repo-a'
const REPO_B = 'repo-b'
const WS_1 = `${REPO_A}::/ws1`
const WS_2 = `${REPO_B}::/ws2`
const ID_1 = workspaceIdentityOf(HOST, WS_1)

function makeRow(id: string, repoId = REPO_A): Worktree {
  return {
    id,
    repoId,
    hostId: HOST,
    path: id.split('::')[1] ?? '/ws',
    head: 'abc',
    branch: 'refs/heads/main',
    isBare: false,
    isMainWorktree: false,
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedLinearIssue: null,
    linkedPR: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0
  }
}

function createHarness() {
  const rows = [makeRow(WS_1, REPO_A), makeRow(WS_2, REPO_B)]
  const liveWindows = new Set<string>([MAIN_WINDOW_KEY])
  const readyWindows = new Set<string>([MAIN_WINDOW_KEY])
  const closedWindows: string[] = []
  const openRequests: { kind: string; windowKey: string; bounds?: unknown }[] = []
  const movedNotices: {
    windowKey: string
    from: string
    to: string
    reason: string
    closedItem?: WindowClaim
  }[] = []
  const persistedPayloads = new Map<string, WindowOwnershipPayload>()

  const ports: WindowOwnershipPorts = {
    windows: {
      isLive: (key) => liveWindows.has(key),
      isReady: (key) => readyWindows.has(key),
      openWindow: (req) => {
        openRequests.push({ kind: req.kind, windowKey: req.windowKey, bounds: req.bounds })
        liveWindows.add(req.windowKey)
        readyWindows.add(req.windowKey)
        return true
      },
      waitUntilReady: async (key) => readyWindows.has(key),
      destroyWindow: (key) => {
        liveWindows.delete(key)
        readyWindows.delete(key)
      },
      closeWindow: (key) => {
        closedWindows.push(key)
        liveWindows.delete(key)
        readyWindows.delete(key)
      },
      focusWindow: () => true,
      requestRelease: async (_windowKey, request) => ({
        transferId: request.transferId,
        heldInput: {}
      }),
      notifyReleaseAborted: () => {},
      broadcastChanged: () => {},
      sendMoved: (windowKey, notice) => {
        movedNotices.push({
          windowKey,
          from: notice.fromWindowKey,
          to: notice.toWindowKey,
          reason: notice.reason
        })
      },
      sendMoveFailed: () => {},
      getBounds: () => ({ x: 100, y: 120, width: 900, height: 700 }),
      listRegisteredWindowKeys: () => [...liveWindows]
    },
    ptys: {
      movePtyToWindow: () => true,
      bindPtyToWindow: () => {},
      clearPtyHolder: () => {}
    },
    layout: { publishOwnerChange: () => {} },
    persistence: {
      setWindowPayload: (windowKey, payload) => {
        persistedPayloads.set(windowKey, payload)
      },
      clearWindowPayload: (windowKey) => {
        persistedPayloads.delete(windowKey)
      }
    },
    catalog: {
      getMembershipInput: () => ({ rows }),
      getRestoreCatalogSnapshot: () => ({
        registeredProjects: new Set([
          projectIdentityOf(HOST, REPO_A),
          projectIdentityOf(HOST, REPO_B)
        ]),
        existingFolderWorkspaces: new Set()
      }),
      hasProject: (hostId, repoId) => hostId === HOST && (repoId === REPO_A || repoId === REPO_B),
      findWorkspaceRow: (hostId, workspaceKey) => {
        const row = rows.find((r) => (r.hostId ?? HOST) === hostId && r.id === workspaceKey)
        return row
          ? { exists: true, isArchived: row.isArchived, instanceId: row.instanceId }
          : { exists: false, isArchived: false }
      },
      getMainActiveWorkspace: () => ({ hostId: HOST, workspaceKey: WS_1 }),
      getMainActiveRepoId: () => REPO_A
    }
  }

  const service = new WindowOwnershipService(ports)
  return { service, ports, liveWindows, readyWindows, closedWindows, openRequests, movedNotices }
}

describe('WindowOwnershipService close/release invariants (U2)', () => {
  it('release returns ownership silently without sending a return-to-main notice', async () => {
    const h = createHarness()
    const claim: WindowClaim = { kind: 'workspace', hostId: HOST, workspaceKey: WS_1 }
    const opened = await h.service.claim(claim, 'new-window', { cause: 'user' })
    expect(opened.ok).toBe(true)
    if (!opened.ok) {
      return
    }
    const wsWin = opened.windowKey
    expect(h.service.ownerOf(ID_1)).toBe(wsWin)

    await h.service.release(wsWin)
    expect(h.service.ownerOf(ID_1)).toBe(MAIN_WINDOW_KEY)
    expect(h.closedWindows).toContain(wsWin)
    expect(
      h.movedNotices.filter((n) => n.windowKey === MAIN_WINDOW_KEY && n.reason === 'release')
    ).toEqual([])
  })

  it('release reopens and awaits closed main before committing (F1/F8) and rolls back on commit failure (F6)', async () => {
    const h = createHarness()
    const events: string[] = []
    let resolveMainReady!: (ready: boolean) => void
    const mainReadyGate = new Promise<boolean>((resolve) => {
      resolveMainReady = resolve
    })
    h.service.setPorts({
      windows: {
        ...h.ports.windows,
        openMainWindow: () => {
          events.push('openMainWindow')
          h.liveWindows.add(MAIN_WINDOW_KEY)
          return true
        },
        waitUntilReady: async (key) => {
          if (key === MAIN_WINDOW_KEY) {
            events.push('waitUntilReady:main:start')
            const ready = await mainReadyGate
            if (ready) {
              h.readyWindows.add(MAIN_WINDOW_KEY)
            }
            events.push('waitUntilReady:main:done')
            return ready
          }
          return h.readyWindows.has(key)
        }
      }
    })

    const claim: WindowClaim = { kind: 'workspace', hostId: HOST, workspaceKey: WS_1 }
    const opened = await h.service.claim(claim, 'new-window', { cause: 'user' })
    expect(opened.ok).toBe(true)
    if (!opened.ok) {
      return
    }
    const wsWin = opened.windowKey
    h.liveWindows.delete(MAIN_WINDOW_KEY)
    h.readyWindows.delete(MAIN_WINDOW_KEY)
    events.length = 0

    const releasePromise = h.service.release(wsWin)
    await Promise.resolve()
    await Promise.resolve()
    expect(events).toEqual(['openMainWindow', 'waitUntilReady:main:start'])
    expect(h.service.ownerOf(ID_1)).toBe(wsWin)

    resolveMainReady(true)
    await releasePromise
    expect(events).toEqual([
      'openMainWindow',
      'waitUntilReady:main:start',
      'waitUntilReady:main:done'
    ])
    expect(h.service.ownerOf(ID_1)).toBe(MAIN_WINDOW_KEY)

    // F6: when release fails to commit (PTY holder move fails), ownership stays intact.
    const hFail = createHarness()
    const openedFail = await hFail.service.claim(claim, 'new-window', { cause: 'user' })
    expect(openedFail.ok).toBe(true)
    if (!openedFail.ok) {
      return
    }
    hFail.service.bindPty('pty-fail', ID_1)
    hFail.service.setPorts({
      ptys: {
        ...hFail.ports.ptys,
        movePtyToWindow: (ptyId) => ptyId !== 'pty-fail'
      }
    })
    await hFail.service.release(openedFail.windowKey)
    expect(hFail.service.ownerOf(ID_1)).toBe(openedFail.windowKey)
  })

  it('H4/H2/H3/H6: WorkspaceLayoutStream sends per-file editorDrafts records to desktop windows only, omits drafts on tab-group changes and non-window streams, and suppresses self-echoes', () => {
    let ownerWindowKey = 'win-popout'
    const writeListeners = new Set<
      (hostId: ExecutionHostId | null, workspaces?: ReadonlySet<string>) => void
    >()
    const opEndListeners = new Set<(hostIds: readonly ExecutionHostId[] | null) => void>()
    const fileA = '/ws1/server.ts'
    const fileB = '/ws1/config.ts'
    const draftKeyA = editorFileKey({ filePath: fileA })
    const draftKeyB = editorFileKey({ filePath: fileB })
    const openFileA = {
      filePath: fileA,
      relativePath: 'server.ts',
      worktreeId: WS_1,
      language: 'typescript',
      dirtyDraftContent: 'draft A v1',
      lastKnownDiskSignature: 'sig-a1'
    }
    const openFileB = {
      filePath: fileB,
      relativePath: 'config.ts',
      worktreeId: WS_1,
      language: 'typescript',
      dirtyDraftContent: 'draft B v1',
      lastKnownDiskSignature: 'sig-b1'
    }
    let session: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      openFilesByWorktree: {
        [WS_1]: [openFileA, openFileB]
      },
      unifiedTabs: {
        [WS_1]: [
          {
            id: 'tab-server',
            entityId: fileA,
            groupId: 'grp-1',
            worktreeId: WS_1,
            contentType: 'editor',
            label: 'server.ts',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: 1,
            lastFocusedAt: 1
          },
          {
            id: 'tab-config',
            entityId: fileB,
            groupId: 'grp-1',
            worktreeId: WS_1,
            contentType: 'editor',
            label: 'config.ts',
            customLabel: null,
            color: null,
            sortOrder: 1,
            createdAt: 2,
            lastFocusedAt: 2
          }
        ]
      },
      tabGroups: {
        [WS_1]: [
          {
            id: 'grp-1',
            worktreeId: WS_1,
            activeTabId: 'tab-server',
            tabOrder: ['tab-server', 'tab-config']
          }
        ]
      },
      tabGroupLayouts: {
        [WS_1]: { type: 'leaf', groupId: 'grp-1' }
      }
    }

    const flushWrite = (writerWindowKey: string | null): void => {
      runWithDraftWriteWindow(writerWindowKey, () => {
        for (const listener of writeListeners) {
          listener(LOCAL_EXECUTION_HOST_ID, new Set([WS_1]))
        }
      })
      for (const listener of opEndListeners) {
        listener([LOCAL_EXECUTION_HOST_ID])
      }
    }

    const stream = new WorkspaceLayoutStream({
      store: () => ({
        getWorkspaceSession: () => session,
        getWorkspaceSessionHostIds: () => [LOCAL_EXECUTION_HOST_ID],
        onWorkspaceSessionWritten: (listener) => {
          writeListeners.add(listener)
          return () => writeListeners.delete(listener)
        },
        onWorkspaceSessionOperationEnded: (listener) => {
          opEndListeners.add(listener)
          return () => opEndListeners.delete(listener)
        }
      }),
      homeHostId: () => LOCAL_EXECUTION_HOST_ID,
      liveTitle: () => null
    })

    // Non-window subscriber (phones / web / paired clients) must never receive unsaved draft text.
    const nonWindowEvents: WorkspaceLayoutStreamEvent[] = []
    const nonWindowSub = stream.subscribe((event) => nonWindowEvents.push(event))
    expect(nonWindowSub.snapshot[0]?.layout.editorDrafts).toBeUndefined()

    const mainEvents: WorkspaceLayoutStreamEvent[] = []
    const mainSub = stream.subscribeForWindow({
      windowKey: MAIN_WINDOW_KEY,
      shareOf: () => (ownerWindowKey === MAIN_WINDOW_KEY ? { kind: 'all' } : { kind: 'none' }),
      onEvent: (event) => mainEvents.push(event)
    })
    expect(mainSub.snapshot).toEqual([])

    // Transfer ownership from pop-out -> main: desktop window gets full drafts; non-window gets none.
    ownerWindowKey = MAIN_WINDOW_KEY
    stream.publishOwnerChange([ID_1])
    expect(mainEvents).toHaveLength(1)
    const moveFrame = mainEvents[0]!
    const movedChange =
      moveFrame.type === 'records'
        ? moveFrame.workspaces.find((w) => w.key === WS_1 && w.change === 'layout')
        : undefined
    const movedLayout =
      movedChange?.change === 'layout'
        ? movedChange.layout
        : moveFrame.type === 'workspace'
          ? moveFrame.layout
          : undefined
    expect(movedLayout?.editorDrafts).toEqual({
      [draftKeyA]: { dirtyDraftContent: 'draft A v1', lastKnownDiskSignature: 'sig-a1' },
      [draftKeyB]: { dirtyDraftContent: 'draft B v1', lastKnownDiskSignature: 'sig-b1' }
    })

    // Tab-group reorder while both files are dirty must NOT resend any editorDrafts.
    const mainCountBeforeReorder = mainEvents.length
    session = {
      ...session,
      tabGroups: {
        [WS_1]: [
          {
            id: 'grp-1',
            worktreeId: WS_1,
            activeTabId: 'tab-config',
            tabOrder: ['tab-config', 'tab-server']
          }
        ]
      }
    }
    flushWrite(MAIN_WINDOW_KEY)
    expect(mainEvents.length).toBe(mainCountBeforeReorder + 1)
    const reorderFrame = mainEvents.at(-1)!
    if (reorderFrame.type === 'records') {
      const wsChange = reorderFrame.workspaces.find((w) => w.key === WS_1)
      expect(wsChange?.change).toBe('records')
      if (wsChange?.change === 'records') {
        expect(wsChange.editorDrafts).toBeUndefined()
        expect('editorDrafts' in (wsChange.workspace ?? {})).toBe(false)
      }
    }

    // Late write (non-main writer) updates ONLY file B: ships per-file editorDrafts record for file B only, never file A, never to non-window subscribers.
    const nonWindowCountBeforeDraft = nonWindowEvents.length
    session = {
      ...session,
      openFilesByWorktree: {
        [WS_1]: [
          openFileA,
          {
            ...openFileB,
            dirtyDraftContent: 'draft B v2 late',
            lastKnownDiskSignature: 'sig-b2'
          }
        ]
      }
    }
    flushWrite(null)
    expect(nonWindowEvents.length).toBe(nonWindowCountBeforeDraft)
    const lateFrame = mainEvents.at(-1)
    const lateChange =
      lateFrame?.type === 'records'
        ? lateFrame.workspaces.find((w) => w.key === WS_1 && w.change === 'records')
        : undefined
    expect(lateChange?.change).toBe('records')
    if (lateChange?.change === 'records') {
      expect(lateChange.workspace).toBeUndefined()
      expect(lateChange.editorDrafts).toEqual({
        set: [
          {
            key: draftKeyB,
            dirtyDraftContent: 'draft B v2 late',
            lastKnownDiskSignature: 'sig-b2'
          }
        ]
      })
    }

    // Self-write from main (normal typing) must not echo a draft frame back to main or non-window subscribers.
    const mainCountBeforeSelfWrite = mainEvents.length
    session = {
      ...session,
      openFilesByWorktree: {
        [WS_1]: [
          {
            ...openFileA,
            dirtyDraftContent: 'draft A typed locally',
            lastKnownDiskSignature: 'sig-a1'
          },
          {
            ...openFileB,
            dirtyDraftContent: 'draft B v2 late',
            lastKnownDiskSignature: 'sig-b2'
          }
        ]
      }
    }
    flushWrite(MAIN_WINDOW_KEY)
    expect(mainEvents.length).toBe(mainCountBeforeSelfWrite)
    expect(nonWindowEvents.length).toBe(nonWindowCountBeforeDraft)

    mainSub.unsubscribe()
    nonWindowSub.unsubscribe()
  })
})
