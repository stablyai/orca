// Invariant and regression tests for O1 review follow-ups (REVIEW-55819 R2-R5, REVIEW-55791 N1/N3).
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  projectIdentityOf,
  workspaceIdentityOf,
  type WindowClaim,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type {
  OwnershipReleaseRequest,
  OwnershipReleaseResponse
} from '../../../shared/window-ownership/window-ownership-contracts'
import type { WorktreeLineage } from '../../../shared/worktree/lineage-types'
import type { Worktree } from '../../../shared/worktree/types'
import { applyWorkspaceSessionEntriesPatch } from '../../../shared/workspace-session/workspace-session-entries-patch'
import { ownedEditorFileId } from '../../../shared/workspace-session/workspace-session-pane-ownership'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { WorkspaceViewers } from '../sidebar-inputs/temporal/workspace-viewers'
import { WindowOwnershipService } from './window-ownership'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import {
  ownerOfWorkspace,
  setWindowOwnershipReader,
  windowOwnershipSnapshot
} from './window-ownership-reader'
import { fenceWindowSessionEntriesPatch } from './window-view-entries-fence'
import { fenceWindowSessionPatch, fenceWindowSessionStateSave } from './window-view-save-fence'
import { mergeCloseIntentListForEnvironment } from './window-view-close-intent-frontmatter-fence'
import { CloseIntentProvenanceTracker } from './window-view-close-intent-provenance'
import { createWindowSessionFencer } from './window-view-session-fencer'
import { workspaceIdentityFor } from './workspace-identity-resolution'

const HOST: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
const ENV_ID = 'env-1'
const ENV_HOST = toRuntimeExecutionHostId(ENV_ID)
const REPO_A = 'repo-a'
const REPO_B = 'repo-b'
const WS_1 = `${REPO_A}::/work/a1`
const WS_2 = `${REPO_A}::/work/a2`
const WS_3 = `${REPO_A}::/work/a3`
const WS_B = `${REPO_B}::/work/b1`
const ID_1 = workspaceIdentityOf(HOST, WS_1)
const ID_2 = workspaceIdentityOf(HOST, WS_2)
const ID_3 = workspaceIdentityOf(HOST, WS_3)
const ID_B = workspaceIdentityOf(HOST, WS_B)
const ENV_ID_2 = workspaceIdentityOf(ENV_HOST, WS_2)

function row(id: string, repoId = REPO_A): Worktree {
  return {
    id,
    repoId,
    hostId: HOST,
    instanceId: `${id}-inst`,
    path: id.split('::')[1] ?? '/work/a',
    head: 'abc123',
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

function baseSession(): WorkspaceSessionState {
  return {
    activeRepoId: REPO_A,
    activeWorktreeId: WS_1,
    activeTabId: null,
    tabsByWorktree: {},
    terminalLayoutsByTabId: {}
  }
}

describe('O1 follow-ups: view-save fence (REVIEW-55819 R2)', () => {
  it('R2a. preserves and merges close-intent maps recorded or cleared in a secondary window', () => {
    const ownerOf = (ws: WorkspaceIdentity): string => (ws === ENV_ID_2 ? 'win-2' : MAIN_WINDOW_KEY)
    const mainBrowserIntent = { browserPageId: 'page-1', worktreeId: WS_1, closedAt: 100 }
    const win2BrowserIntent = { browserPageId: 'page-2', worktreeId: WS_2, closedAt: 200 }
    const mainTabIntent = { hostTabIds: ['ht-1'], worktreeId: WS_1, closedAt: 101 }
    const win2TabIntent = { hostTabIds: ['ht-2'], worktreeId: WS_2, closedAt: 201 }

    const stored: WorkspaceSessionState = {
      ...baseSession(),
      clientHostedBrowserCloseIntentsByEnvironment: { [ENV_ID]: [mainBrowserIntent] },
      pairedTerminalTabCloseIntentsByEnvironment: { [ENV_ID]: [mainTabIntent] }
    }

    // Secondary window records close intents for WS_2 via full save (and tries to tamper with WS_1).
    const fullSave = fenceWindowSessionStateSave(
      stored,
      {
        ...baseSession(),
        clientHostedBrowserCloseIntentsByEnvironment: {
          [ENV_ID]: [
            { browserPageId: 'tampered', worktreeId: WS_1, closedAt: 999 },
            win2BrowserIntent
          ]
        },
        pairedTerminalTabCloseIntentsByEnvironment: {
          [ENV_ID]: [win2TabIntent]
        }
      },
      HOST,
      'win-2',
      ownerOf,
      true
    )
    expect(fullSave.state.clientHostedBrowserCloseIntentsByEnvironment).toEqual({
      [ENV_ID]: [mainBrowserIntent, win2BrowserIntent]
    })
    expect(fullSave.state.pairedTerminalTabCloseIntentsByEnvironment).toEqual({
      [ENV_ID]: [mainTabIntent, win2TabIntent]
    })

    // Secondary window clears its WS_2 intent via session:patch without dropping main's WS_1 intent.
    const patchClear = fenceWindowSessionPatch(
      fullSave.state,
      {
        clientHostedBrowserCloseIntentsByEnvironment: {},
        pairedTerminalTabCloseIntentsByEnvironment: { [ENV_ID]: [] }
      },
      HOST,
      'win-2',
      ownerOf,
      true
    )
    expect(patchClear.patch.clientHostedBrowserCloseIntentsByEnvironment).toEqual({
      [ENV_ID]: [mainBrowserIntent]
    })
    expect(patchClear.patch.pairedTerminalTabCloseIntentsByEnvironment).toEqual({
      [ENV_ID]: [mainTabIntent]
    })

    // Secondary window records close intent via session:patch-entries and applying it persists both.
    const entriesResult = fenceWindowSessionEntriesPatch(
      stored,
      {
        fields: {},
        entries: {
          clientHostedBrowserCloseIntentsByEnvironment: {
            set: { [ENV_ID]: [win2BrowserIntent] },
            remove: []
          }
        }
      },
      HOST,
      'win-2',
      ownerOf,
      true
    )
    const applied = applyWorkspaceSessionEntriesPatch(stored, entriesResult.entriesPatch)
    expect(applied.clientHostedBrowserCloseIntentsByEnvironment).toEqual({
      [ENV_ID]: [mainBrowserIntent, win2BrowserIntent]
    })
  })

  it('R2b. main full save merges secondary window history, shutdown worktrees, and close intents', () => {
    const ownerOf = (ws: WorkspaceIdentity): string =>
      ws === ID_2 || ws === ENV_ID_2 ? 'win-2' : MAIN_WINDOW_KEY
    const mainVisit = {
      url: 'https://example.test/main',
      normalizedUrl: 'https://example.test/main',
      title: 'main',
      lastVisitedAt: 100,
      visitCount: 1
    }
    const win2Visit = {
      url: 'https://example.test/win2',
      normalizedUrl: 'https://example.test/win2',
      title: 'win2',
      lastVisitedAt: 200,
      visitCount: 2
    }
    const mainDoc = {
      docLocation: {
        kind: 'workspace-doc' as const,
        worktreeId: WS_1,
        filePath: '/work/a1/README.md'
      },
      title: 'a1',
      lastVisitedAt: 100,
      visitCount: 1
    }
    const win2Doc = {
      docLocation: {
        kind: 'workspace-doc' as const,
        worktreeId: WS_2,
        filePath: '/work/a2/README.md'
      },
      title: 'a2',
      lastVisitedAt: 200,
      visitCount: 1
    }
    const win2Intent = { browserPageId: 'page-2', worktreeId: WS_2, closedAt: 250 }

    const stored: WorkspaceSessionState = {
      ...baseSession(),
      browserUrlHistory: [win2Visit, mainVisit],
      workspaceDocHistory: [win2Doc, mainDoc],
      activeWorktreeIdsOnShutdown: [WS_1, WS_2],
      clientHostedBrowserCloseIntentsByEnvironment: { [ENV_ID]: [win2Intent] }
    }

    // Main's stale in-memory full save lacks win-2's history and close intents.
    const mainSave = fenceWindowSessionStateSave(
      stored,
      {
        ...baseSession(),
        browserUrlHistory: [mainVisit],
        workspaceDocHistory: [mainDoc],
        activeWorktreeIdsOnShutdown: [WS_1],
        clientHostedBrowserCloseIntentsByEnvironment: {}
      },
      HOST,
      MAIN_WINDOW_KEY,
      ownerOf,
      true
    )

    expect(mainSave.state.browserUrlHistory?.map((entry) => entry.url)).toEqual([
      win2Visit.url,
      mainVisit.url
    ])
    expect(mainSave.state.workspaceDocHistory?.map((entry) => entry.title)).toEqual(['a2', 'a1'])
    expect(new Set(mainSave.state.activeWorktreeIdsOnShutdown)).toEqual(new Set([WS_1, WS_2]))
    expect(mainSave.state.clientHostedBrowserCloseIntentsByEnvironment).toEqual({
      [ENV_ID]: [win2Intent]
    })
  })

  it('R2c. secondary window can remove its own markdownFrontmatterVisible key without touching main files', () => {
    const ownerOf = (ws: WorkspaceIdentity): string => (ws === ID_2 ? 'win-2' : MAIN_WINDOW_KEY)
    const ws1FileId = ownedEditorFileId('/work/a1/README.md', WS_1, null)
    const ws2FileId = ownedEditorFileId('/work/a2/README.md', WS_2, null)
    const ws2RawPath = '/work/a2/NOTES.md'

    const stored: WorkspaceSessionState = {
      ...baseSession(),
      openFilesByWorktree: {
        [WS_2]: [
          {
            filePath: ws2RawPath,
            relativePath: 'NOTES.md',
            worktreeId: WS_2,
            language: 'markdown'
          }
        ]
      },
      markdownFrontmatterVisible: {
        [ws1FileId]: false,
        [ws2FileId]: false,
        [ws2RawPath]: false
      }
    }

    // win-2 removes both its own files (returning them to default visible) and omits main's file.
    const fullSave = fenceWindowSessionStateSave(
      stored,
      {
        ...baseSession(),
        markdownFrontmatterVisible: {}
      },
      HOST,
      'win-2',
      ownerOf,
      true
    )
    expect(fullSave.state.markdownFrontmatterVisible).toEqual({
      [ws1FileId]: false
    })

    // entriesPatch also allows removing owned file keys and blocks removing foreign file keys.
    const entries = fenceWindowSessionEntriesPatch(
      stored,
      {
        fields: {},
        entries: {
          markdownFrontmatterVisible: {
            set: {},
            remove: [ws1FileId, ws2FileId, ws2RawPath]
          }
        }
      },
      HOST,
      'win-2',
      ownerOf,
      true
    )
    const applied = applyWorkspaceSessionEntriesPatch(stored, entries.entriesPatch)
    expect(applied.markdownFrontmatterVisible).toEqual({
      [ws1FileId]: false
    })
  })
})

describe('O1 follow-ups: reconcile coalescing, re-quiesce, and PTY validation (REVIEW-55819 R3-R5)', () => {
  type PendingRelease = {
    readonly windowKey: string
    readonly request: OwnershipReleaseRequest
    readonly answer: (response: OwnershipReleaseResponse | null) => void
  }

  function makeHarness(initialRows: Worktree[] = [row(WS_1), row(WS_2), row(WS_B, REPO_B)]) {
    const rows = [...initialRows]
    const lineageById: Record<string, WorktreeLineage> = {}
    const live = new Set<string>([MAIN_WINDOW_KEY])
    const holders = new Map<string, string>()
    const written: { ptyId: string; text: string }[] = []
    const pendingReleases: PendingRelease[] = []
    let releaseMode: 'auto' | 'manual' = 'auto'
    const getMembershipInput = vi.fn(() => ({ rows, lineageById }))

    const ports: WindowOwnershipPorts = {
      windows: {
        isLive: (key) => live.has(key),
        isReady: (key) => live.has(key),
        openWindow: (req) => {
          live.add(req.windowKey)
          return true
        },
        waitUntilReady: async (key) => live.has(key),
        destroyWindow: (key) => void live.delete(key),
        closeWindow: (key) => void live.delete(key),
        focusWindow: () => true,
        requestRelease: (windowKey, request) =>
          releaseMode === 'auto'
            ? Promise.resolve({ transferId: request.transferId, heldInput: {} })
            : new Promise((resolve) => {
                pendingReleases.push({ windowKey, request, answer: resolve })
              }),
        notifyReleaseAborted: () => {},
        broadcastChanged: () => {},
        sendMoved: () => {},
        sendMoveFailed: () => {},
        getBounds: () => null,
        listRegisteredWindowKeys: () => [...live]
      },
      ptys: {
        movePtyToWindow: (ptyId, target, heldInput) => {
          if (target !== MAIN_WINDOW_KEY && !live.has(target)) {
            return false
          }
          holders.set(ptyId, target)
          if (heldInput) {
            written.push({ ptyId, text: heldInput })
          }
          return true
        },
        bindPtyToWindow: (ptyId, owner) => void holders.set(ptyId, owner),
        clearPtyHolder: (ptyId) => void holders.delete(ptyId)
      },
      layout: { publishOwnerChange: () => {} },
      persistence: { setWindowPayload: () => {}, clearWindowPayload: () => {} },
      catalog: {
        getMembershipInput,
        getRestoreCatalogSnapshot: () => ({
          registeredProjects: new Set([
            projectIdentityOf(HOST, REPO_A),
            projectIdentityOf(HOST, REPO_B)
          ]),
          existingFolderWorkspaces: new Set()
        }),
        hasProject: () => true,
        findWorkspaceRow: (hostId, key) => {
          const found = rows.find((r) => (r.hostId ?? HOST) === hostId && r.id === key)
          return found ? { exists: true, isArchived: false } : { exists: false, isArchived: false }
        },
        getMainActiveWorkspace: () => null,
        getMainActiveRepoId: () => null
      }
    }
    const service = new WindowOwnershipService(ports)
    return {
      service,
      rows,
      lineageById,
      live,
      holders,
      written,
      pendingReleases,
      getMembershipInput,
      manualRelease: () => {
        releaseMode = 'manual'
      },
      autoRelease: () => {
        releaseMode = 'auto'
      }
    }
  }

  const flushMicrotasks = async (): Promise<void> => {
    for (let i = 0; i < 20; i += 1) {
      await Promise.resolve()
    }
  }

  it('R3. coalesces multiple scheduleMembershipReconcile calls in one task to a single plan', async () => {
    const h = makeHarness([row(WS_1)])
    const projectClaim: WindowClaim = { kind: 'project', hostId: HOST, repoId: REPO_A }
    const claimed = await h.service.claim(projectClaim, 'new-window', { cause: 'user' })
    expect(claimed.ok).toBe(true)
    const projectWin = claimed.ok ? claimed.windowKey : ''

    h.getMembershipInput.mockClear()
    h.rows.push(row(WS_2))

    // Five rows revisions in the same synchronous task must not plan synchronously.
    for (let i = 0; i < 5; i += 1) {
      h.service.scheduleMembershipReconcile()
    }
    expect(h.getMembershipInput).toHaveBeenCalledTimes(0)

    // After the microtask runs, membership is planned once and the new workspace commits immediately.
    await flushMicrotasks()
    expect(h.getMembershipInput).toHaveBeenCalledTimes(1)
    expect(h.service.ownerOf(ID_2)).toBe(projectWin)

    // When bindPty fires synchronously after a new row arrives, it flushes once, binds directly
    // to the project window (never main), and the queued microtask skips re-planning.
    h.getMembershipInput.mockClear()
    h.rows.push(row(WS_3))
    h.service.scheduleMembershipReconcile()
    h.service.bindPty('pty-3', ID_3)
    expect(h.holders.get('pty-3')).toBe(projectWin)
    expect(h.service.ownerOf(ID_3)).toBe(projectWin)
    expect(h.getMembershipInput).toHaveBeenCalledTimes(1)

    await flushMicrotasks()
    expect(h.getMembershipInput).toHaveBeenCalledTimes(1)
  })

  it('R4. re-quiesces a newly-exposed live source discovered during commit re-plan', async () => {
    const h = makeHarness([row(WS_1), row(WS_B, REPO_B)])
    h.service.bindPty('pty-1', ID_1)
    h.service.bindPty('pty-b', ID_B)
    h.manualRelease()

    // Start claiming REPO_A (initially moves only WS_1 from main).
    const claimPromise = h.service.claim(
      { kind: 'project', hostId: HOST, repoId: REPO_A },
      'new-window',
      { cause: 'user' }
    )
    await flushMicrotasks()
    expect(h.pendingReleases).toHaveLength(1)
    expect(h.pendingReleases[0].request.workspaces).toEqual([ID_1])

    // While main is quiescing WS_1, WS_B is re-parented under WS_1 so it now joins REPO_A's project window.
    h.lineageById[WS_B] = {
      worktreeId: WS_B,
      worktreeInstanceId: `${WS_B}-inst`,
      parentWorktreeId: WS_1,
      parentWorktreeInstanceId: `${WS_1}-inst`,
      origin: 'orchestration',
      capture: { source: 'explicit-cli-flag', confidence: 'explicit' },
      createdAt: 1
    }
    h.pendingReleases[0].answer({
      transferId: h.pendingReleases[0].request.transferId,
      heldInput: { 'pty-1': 'keys-ws1' }
    })
    await flushMicrotasks()

    // Commit re-plan must detect that WS_B was not quiesced yet and quiesce main for WS_B first.
    expect(h.pendingReleases).toHaveLength(2)
    expect(h.pendingReleases[1].windowKey).toBe(MAIN_WINDOW_KEY)
    expect(h.pendingReleases[1].request.workspaces).toEqual([ID_B])
    h.pendingReleases[1].answer({
      transferId: h.pendingReleases[1].request.transferId,
      heldInput: { 'pty-b': 'keys-wsb' }
    })

    const result = await claimPromise
    expect(result.ok).toBe(true)
    const projectWin = result.ok ? result.windowKey : ''
    expect(h.service.ownerOf(ID_1)).toBe(projectWin)
    expect(h.service.ownerOf(ID_B)).toBe(projectWin)
    expect(h.written).toEqual([
      { ptyId: 'pty-1', text: 'keys-ws1' },
      { ptyId: 'pty-b', text: 'keys-wsb' }
    ])
  })

  it('R5. ignores heldInput entries in a release reply for PTYs outside the requested workspaces', async () => {
    const h = makeHarness([row(WS_1), row(WS_2)])
    h.service.bindPty('pty-1', ID_1)
    h.service.bindPty('pty-2', ID_2)
    h.manualRelease()

    const move = h.service.claim(
      { kind: 'workspace', hostId: HOST, workspaceKey: WS_1 },
      'new-window',
      { cause: 'user' }
    )
    await flushMicrotasks()
    expect(h.pendingReleases).toHaveLength(1)
    expect(h.pendingReleases[0].request.workspaces).toEqual([ID_1])

    // Forged/buggy reply includes pty-2 (belongs to WS_2) and an unbound pty-unknown.
    h.pendingReleases[0].answer({
      transferId: h.pendingReleases[0].request.transferId,
      heldInput: {
        'pty-1': 'legit',
        'pty-2': 'forged-other-workspace',
        'pty-unknown': 'forged-unknown'
      }
    })
    expect((await move).ok).toBe(true)
    expect(h.written).toEqual([{ ptyId: 'pty-1', text: 'legit' }])
  })
})

describe('O1 follow-ups: ownership reader and identity normalization (REVIEW-55791 N1, N3)', () => {
  afterEach(() => {
    setWindowOwnershipReader(null)
  })

  it('N1. throws instead of silently returning main when WindowOwnershipReader is unwired', () => {
    setWindowOwnershipReader(null)
    expect(() => ownerOfWorkspace(ID_1)).toThrow('WindowOwnershipReader is not wired')
    expect(() => windowOwnershipSnapshot()).toThrow('WindowOwnershipReader is not wired')
  })

  it('H3. close intents survive workspace ownership transfer until the recorder or a hydrated owner clears them', () => {
    let ownerOfWs2 = MAIN_WINDOW_KEY
    let hasSecondary = false
    const fencer = createWindowSessionFencer({
      ownerOf: (ws) => (ws === ENV_ID_2 ? ownerOfWs2 : MAIN_WINDOW_KEY),
      hasSecondaryClaims: () => hasSecondary,
      updateWindowView: () => {}
    })

    const browserIntent = { browserPageId: 'page-2', worktreeId: WS_2, closedAt: 100 }
    const terminalIntent = {
      worktreeId: WS_2,
      hostTabIds: ['host-tab-2'],
      closedAt: 100
    }

    // Main records both close intents while single-window (even during a boot race before win-2's claim commits).
    const initial = baseSession()
    const afterMainRecord = fencer.fenceState(
      initial,
      {
        ...initial,
        clientHostedBrowserCloseIntentsByEnvironment: { [ENV_ID]: [browserIntent] },
        pairedTerminalTabCloseIntentsByEnvironment: { [ENV_ID]: [terminalIntent] }
      },
      HOST,
      MAIN_WINDOW_KEY
    )

    // WS_2 now moves to win-2, which never hydrated or recorded those intents.
    hasSecondary = true
    ownerOfWs2 = 'win-2'

    // win-2's full save, patch, and entriesPatch (which omit the unknown intents) must preserve them.
    const afterWin2State = fencer.fenceState(
      afterMainRecord,
      {
        ...baseSession(),
        clientHostedBrowserCloseIntentsByEnvironment: {},
        pairedTerminalTabCloseIntentsByEnvironment: {}
      },
      HOST,
      'win-2'
    )
    expect(afterWin2State.clientHostedBrowserCloseIntentsByEnvironment).toEqual({
      [ENV_ID]: [browserIntent]
    })
    expect(afterWin2State.pairedTerminalTabCloseIntentsByEnvironment).toEqual({
      [ENV_ID]: [terminalIntent]
    })

    const afterWin2Patch = fencer.fencePatch(
      afterWin2State,
      {
        clientHostedBrowserCloseIntentsByEnvironment: {},
        pairedTerminalTabCloseIntentsByEnvironment: { [ENV_ID]: [] }
      },
      HOST,
      'win-2'
    )
    expect(afterWin2Patch.clientHostedBrowserCloseIntentsByEnvironment).toEqual({
      [ENV_ID]: [browserIntent]
    })
    expect(afterWin2Patch.pairedTerminalTabCloseIntentsByEnvironment).toEqual({
      [ENV_ID]: [terminalIntent]
    })

    const win2Entries = fencer.fenceEntriesPatch(
      afterWin2State,
      {
        fields: {},
        entries: {
          clientHostedBrowserCloseIntentsByEnvironment: { set: {}, remove: [ENV_ID] },
          pairedTerminalTabCloseIntentsByEnvironment: { set: { [ENV_ID]: [] }, remove: [] }
        }
      },
      HOST,
      'win-2'
    )
    const afterWin2Entries = applyWorkspaceSessionEntriesPatch(afterWin2State, win2Entries)
    const storedAfterWin2Entries: WorkspaceSessionState = {
      ...afterWin2State,
      ...afterWin2Entries
    }
    expect(storedAfterWin2Entries.clientHostedBrowserCloseIntentsByEnvironment).toEqual({
      [ENV_ID]: [browserIntent]
    })
    expect(storedAfterWin2Entries.pairedTerminalTabCloseIntentsByEnvironment).toEqual({
      [ENV_ID]: [terminalIntent]
    })

    // Original recorder (main) replaying and clearing browserIntent removes it even though win-2 owns WS_2.
    const afterMainClear = fencer.fencePatch(
      storedAfterWin2Entries,
      {
        clientHostedBrowserCloseIntentsByEnvironment: {},
        pairedTerminalTabCloseIntentsByEnvironment: { [ENV_ID]: [terminalIntent] }
      },
      HOST,
      MAIN_WINDOW_KEY
    )
    expect(afterMainClear.clientHostedBrowserCloseIntentsByEnvironment).toEqual({})
    expect(afterMainClear.pairedTerminalTabCloseIntentsByEnvironment).toEqual({
      [ENV_ID]: [terminalIntent]
    })

    // A window that hydrated the remaining intent via session:get and owns WS_2 can clear it after replay.
    const storedBeforeHydrate: WorkspaceSessionState = {
      ...storedAfterWin2Entries,
      clientHostedBrowserCloseIntentsByEnvironment: {},
      pairedTerminalTabCloseIntentsByEnvironment: { [ENV_ID]: [terminalIntent] }
    }
    fencer.noteHydrated('win-2', storedBeforeHydrate)
    const afterHydratedClear = fencer.fencePatch(
      storedBeforeHydrate,
      { pairedTerminalTabCloseIntentsByEnvironment: {} },
      HOST,
      'win-2'
    )
    expect(afterHydratedClear.pairedTerminalTabCloseIntentsByEnvironment).toEqual({})
  })

  it('N1. WorkspaceViewers reads its runtime ownership callback directly without needing the global reader', () => {
    setWindowOwnershipReader(null)
    const viewers = new WorkspaceViewers(
      () => 1000,
      (worktreeId, hostId) => workspaceIdentityFor(worktreeId, hostId),
      (ws) => (ws === ID_2 ? 'win-2' : MAIN_WINDOW_KEY)
    )
    viewers.reportClientView(
      'main-client',
      { workspaceIds: [WS_1, WS_2], tabIds: [], presentForMs: 5000 },
      MAIN_WINDOW_KEY
    )
    expect(viewers.isViewing(WS_1, null, HOST)).toBe(true)
    expect(viewers.isViewing(WS_2, null, HOST)).toBe(false)
  })

  it('K1. a cleared close intent does not come back from a later owner holding a stale copy', () => {
    const provenance = new CloseIntentProvenanceTracker()
    const intent = { worktreeId: WS_1, hostTabIds: ['tab-9'], closedAt: 1 }
    const merge = (
      sender: string,
      owner: string,
      storedList: (typeof intent)[],
      incomingList: (typeof intent)[]
    ) =>
      mergeCloseIntentListForEnvironment({
        field: 'pairedTerminalTabCloseIntentsByEnvironment',
        envId: ENV_ID,
        storedList,
        incomingList,
        senderWindowKey: sender,
        ownsIntent: () => sender === owner,
        provenance
      })

    let stored = merge('win-a', 'win-a', [], [intent])
    stored = merge('win-b', 'win-a', stored, [intent])
    stored = merge('win-a', 'win-a', stored, [])
    expect(stored).toEqual([])

    // Workspace moves to win-b, which still holds a stale copy of the cleared intent.
    stored = merge('win-b', 'win-b', stored, [intent])
    expect(stored).toEqual([])

    // A genuinely newer close event for the same tab is still accepted.
    const newerIntent = { ...intent, closedAt: 2 }
    stored = merge('win-b', 'win-b', stored, [newerIntent])
    expect(stored).toEqual([newerIntent])
  })

  it('K2. a late exception thrown after PTY moves in commit does not deliver held input twice', async () => {
    const live = new Set<string>([MAIN_WINDOW_KEY])
    const written: { ptyId: string; text: string }[] = []
    const rows = [row(WS_1)]
    const ports: WindowOwnershipPorts = {
      windows: {
        isLive: (key) => live.has(key),
        isReady: (key) => live.has(key),
        openWindow: (req) => {
          live.add(req.windowKey)
          return true
        },
        waitUntilReady: async (key) => live.has(key),
        destroyWindow: (key) => void live.delete(key),
        closeWindow: (key) => void live.delete(key),
        focusWindow: () => true,
        requestRelease: async (_windowKey, request) => ({
          transferId: request.transferId,
          heldInput: { 'pty-1': 'typed-once' }
        }),
        notifyReleaseAborted: () => {},
        broadcastChanged: () => {},
        sendMoved: () => {},
        sendMoveFailed: () => {},
        getBounds: () => null,
        listRegisteredWindowKeys: () => [...live]
      },
      ptys: {
        movePtyToWindow: (ptyId, target, heldInput) => {
          if (target !== MAIN_WINDOW_KEY && !live.has(target)) {
            return false
          }
          if (heldInput) {
            written.push({ ptyId, text: heldInput })
          }
          return true
        },
        bindPtyToWindow: () => {},
        clearPtyHolder: () => {}
      },
      layout: {
        publishOwnerChange: () => {
          throw new Error('simulated late publish failure')
        }
      },
      persistence: { setWindowPayload: () => {}, clearWindowPayload: () => {} },
      catalog: {
        getMembershipInput: () => ({ rows }),
        getRestoreCatalogSnapshot: () => ({
          registeredProjects: new Set([projectIdentityOf(HOST, REPO_A)]),
          existingFolderWorkspaces: new Set()
        }),
        hasProject: () => true,
        findWorkspaceRow: (hostId, key) => {
          const found = rows.find((r) => (r.hostId ?? HOST) === hostId && r.id === key)
          return found ? { exists: true, isArchived: false } : { exists: false, isArchived: false }
        },
        getMainActiveWorkspace: () => null,
        getMainActiveRepoId: () => null
      }
    }
    const service = new WindowOwnershipService(ports)
    service.bindPty('pty-1', ID_1)

    await expect(
      service.claim({ kind: 'workspace', hostId: HOST, workspaceKey: WS_1 }, 'new-window', {
        cause: 'user'
      })
    ).rejects.toThrow('simulated late publish failure')
    expect(written).toEqual([{ ptyId: 'pty-1', text: 'typed-once' }])
  })
})
