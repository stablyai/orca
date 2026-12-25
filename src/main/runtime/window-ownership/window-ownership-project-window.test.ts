// Invariant tests for project-window ownership (re-created worktrees, bounded row wait, stable window numbers, closing-window guard).
import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  projectIdentityOf,
  workspaceIdentityOf
} from '../../../shared/window-ownership/window-claims'
import type { WorktreeLineage } from '../../../shared/worktree/lineage-types'
import type { Worktree } from '../../../shared/worktree/types'
import { WindowOwnershipService, type WindowOwnershipServiceOptions } from './window-ownership'
import type { WindowOwnershipPorts } from './window-ownership-ports'

const HOST = LOCAL_EXECUTION_HOST_ID
const REPO_A = 'repo-a'
const REPO_B = 'repo-b'
const WS_1 = 'repo-a::/tmp/ws-1'
const WS_2 = 'repo-a::/tmp/ws-2'
const ID_1 = workspaceIdentityOf(HOST, WS_1)
const ID_2 = workspaceIdentityOf(HOST, WS_2)

function row(id: string, repoId = REPO_A, overrides: Partial<Worktree> = {}): Worktree {
  return {
    id,
    repoId,
    instanceId: `${id}-inst`,
    path: `/tmp/${id}`,
    head: 'abc',
    branch: 'refs/heads/feat',
    isBare: false,
    isMainWorktree: false,
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    hostId: HOST,
    ...overrides
  }
}

function makeHarness(
  initialRows: Worktree[],
  options?: WindowOwnershipServiceOptions,
  waitForInitialRows?: () => Promise<void>
) {
  const rows = [...initialRows]
  const lineageById: Record<string, WorktreeLineage> = {}
  const live = new Set<string>([MAIN_WINDOW_KEY])
  let releaseMode: 'auto' | 'manual' = 'auto'
  const pendingReleases: {
    windowKey: string
    request: { transferId: string; workspaces: readonly string[] }
    answer: (r: { transferId: string; heldInput: Record<string, never[]> } | null) => void
  }[] = []
  const getMembershipInput = vi.fn(() => ({ rows: [...rows], lineageById: { ...lineageById } }))
  const ports: Partial<WindowOwnershipPorts> = {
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
      movePtyToWindow: (_ptyId, target) => target === MAIN_WINDOW_KEY || live.has(target),
      bindPtyToWindow: () => {},
      clearPtyHolder: () => {}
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
        return found
          ? { exists: true, isArchived: false, instanceId: found.instanceId }
          : { exists: false, isArchived: false }
      },
      getMainActiveWorkspace: () => null,
      getMainActiveRepoId: () => null,
      ...(waitForInitialRows ? { waitForInitialRows } : {})
    }
  }
  const service = new WindowOwnershipService(ports, options)
  return {
    service,
    rows,
    lineageById,
    live,
    pendingReleases,
    manualRelease: () => {
      releaseMode = 'manual'
    }
  }
}

const flushMicrotasks = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) {
    await Promise.resolve()
  }
}

describe('WindowOwnershipService project-window invariants', () => {
  it('post-scan restore membership refresh serializes behind queued releases and in-flight claim transfers without overwriting applied owners mid-transfer', async () => {
    // Part A: queued release mid-quiesce must finish before post-scan refresh runs.
    let resolveRowsA!: () => void
    const rowsScanA = new Promise<void>((resolve) => {
      resolveRowsA = resolve
    })
    const hA = makeHarness([row(WS_1)], undefined, () => rowsScanA)
    hA.live.add('win-proj-a')
    const restoreA = hA.service.beginRestore(
      Promise.resolve([
        {
          windowKey: 'win-proj-a',
          kind: 'project' as const,
          payload: {
            v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
            claims: [{ kind: 'project' as const, hostId: HOST, repoId: REPO_A }],
            view: { activeWorkspace: null, activeRepoId: null }
          }
        }
      ])
    )
    await hA.service.claimsReady
    expect(hA.service.ownerOf(ID_1)).toBe('win-proj-a')

    hA.manualRelease()
    const releaseRun = hA.service.release('win-proj-a')
    await flushMicrotasks()
    expect(hA.pendingReleases).toHaveLength(1)

    // Initial scan finishes while release holds the mutation queue; refresh must wait behind release.
    hA.rows.push(row(WS_2))
    resolveRowsA()
    await flushMicrotasks()
    expect(hA.service.ownerOf(ID_2)).toBe(MAIN_WINDOW_KEY)

    const relReq = hA.pendingReleases.shift()!
    relReq.answer({ transferId: relReq.request.transferId, heldInput: {} })
    await Promise.all([releaseRun, restoreA])
    expect(hA.service.ownerOf(ID_1)).toBe(MAIN_WINDOW_KEY)
    expect(hA.service.ownerOf(ID_2)).toBe(MAIN_WINDOW_KEY)

    // Part B: in-flight claim transfer holding a workspace lock must finish before post-scan refresh updates that workspace.
    let resolveRowsB!: () => void
    const rowsScanB = new Promise<void>((resolve) => {
      resolveRowsB = resolve
    })
    const hB = makeHarness([], { initialRowsWaitTimeoutMs: 5 }, () => rowsScanB)
    const restoreB = hB.service.beginRestore(
      Promise.resolve([
        {
          windowKey: 'win-proj-b',
          kind: 'project' as const,
          payload: {
            v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
            claims: [{ kind: 'project' as const, hostId: HOST, repoId: REPO_A }],
            view: { activeWorkspace: null, activeRepoId: null }
          }
        }
      ])
    )
    await hB.service.claimsReady
    expect(hB.service.ownerOf(ID_1)).toBe(MAIN_WINDOW_KEY)

    hB.rows.push(row(WS_1))
    hB.manualRelease()
    const claimRun = hB.service.claim(
      { kind: 'workspace', hostId: HOST, workspaceKey: WS_1 },
      'new-window',
      { cause: 'user' }
    )
    await vi.waitFor(() => {
      expect(hB.pendingReleases).toHaveLength(1)
    })

    // Scan resolves while claim(WS_1) is mid-quiesce; ID_1 must stay on MAIN until claim commits.
    hB.rows.push(row(WS_2))
    resolveRowsB()
    await flushMicrotasks()
    expect(hB.service.ownerOf(ID_1)).toBe(MAIN_WINDOW_KEY)

    const claimReq = hB.pendingReleases.shift()!
    claimReq.answer({ transferId: claimReq.request.transferId, heldInput: {} })
    const [claimRes] = await Promise.all([claimRun, restoreB])
    expect(claimRes.ok).toBe(true)
    const claimedWin = claimRes.ok ? claimRes.windowKey : ''
    expect(hB.service.ownerOf(ID_1)).toBe(claimedWin)
    expect(hB.service.ownerOf(ID_2)).toBe('win-proj-b')
  })
})
