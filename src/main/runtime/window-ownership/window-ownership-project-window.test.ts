// Invariant tests for project-window ownership (U3: Decision 5, N6, bounded row wait, stable window numbers, closing-window guard).
import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  projectIdentityOf,
  workspaceIdentityOf,
  type WindowClaim
} from '../../../shared/window-ownership/window-claims'
import type { WorktreeLineage } from '../../../shared/worktree/lineage-types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../shared/workspace/identity/floating-workspace-id'
import type { Worktree } from '../../../shared/worktree/types'
import { OrcaRuntimeService } from '../orca-runtime'
import { WindowOwnershipService, type WindowOwnershipServiceOptions } from './window-ownership'
import type { WindowOwnershipPorts } from './window-ownership-ports'

const HOST = LOCAL_EXECUTION_HOST_ID
const REPO_A = 'repo-a'
const REPO_B = 'repo-b'
const WS_1 = 'repo-a::/tmp/ws-1'
const WS_2 = 'repo-a::/tmp/ws-2'
const WS_B = 'repo-b::/tmp/ws-b'
const ID_1 = workspaceIdentityOf(HOST, WS_1)
const ID_2 = workspaceIdentityOf(HOST, WS_2)
const ID_B = workspaceIdentityOf(HOST, WS_B)
const ID_FLOAT = workspaceIdentityOf(HOST, FLOATING_TERMINAL_WORKTREE_ID)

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
        if (key === FLOATING_TERMINAL_WORKTREE_ID) {
          return { exists: hostId === HOST, isArchived: false, isFloating: true }
        }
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

describe('WindowOwnershipService project-window invariants (U3)', () => {
  it('Owner Decision 5: re-created worktree with a new instanceId drops stale workspace claim and joins its project window', async () => {
    const initialWs1 = row(WS_1)
    const h = makeHarness([initialWs1, row(WS_2)])
    const projectRes = await h.service.claim(
      { kind: 'project', hostId: HOST, repoId: REPO_A },
      'new-window',
      { cause: 'user' }
    )
    expect(projectRes.ok).toBe(true)
    const projectWin = projectRes.ok ? projectRes.windowKey : ''

    const wsClaim: WindowClaim = { kind: 'workspace', hostId: HOST, workspaceKey: WS_1 }
    const wsRes = await h.service.claim(wsClaim, 'new-window', { cause: 'user' })
    expect(wsRes.ok).toBe(true)
    const wsWin = wsRes.ok ? wsRes.windowKey : ''
    expect(h.service.ownerOf(ID_1)).toBe(wsWin)

    // Delete & re-create WS_1 at the same path with a brand-new instanceId.
    h.rows.splice(0, 1, { ...initialWs1, instanceId: `${WS_1}-recreated` })
    await h.service.reconcileCreatedWorktree(HOST, WS_1, `${WS_1}-recreated`)

    expect(h.live.has(wsWin)).toBe(false)
    expect(h.service.ownerOf(ID_1)).toBe(projectWin)
  })

  it('N6: newly created worktree and cross-project child join the project window synchronously via reconcileCreatedWorktree', async () => {
    const h = makeHarness([row(WS_1)])
    const projectRes = await h.service.claim(
      { kind: 'project', hostId: HOST, repoId: REPO_A },
      'new-window',
      { cause: 'user' }
    )
    expect(projectRes.ok).toBe(true)
    const projectWin = projectRes.ok ? projectRes.windowKey : ''

    h.rows.push(row(WS_2))
    await h.service.reconcileCreatedWorktree(HOST, WS_2, `${WS_2}-inst`)
    expect(h.service.ownerOf(ID_2)).toBe(projectWin)

    h.rows.push(row(WS_B, REPO_B))
    h.lineageById[WS_B] = {
      worktreeId: WS_B,
      worktreeInstanceId: `${WS_B}-inst`,
      parentWorktreeId: WS_1,
      parentWorktreeInstanceId: `${WS_1}-inst`,
      origin: 'orchestration',
      capture: { source: 'explicit-cli-flag', confidence: 'explicit' },
      createdAt: 1
    }
    await h.service.reconcileCreatedWorktree(HOST, WS_B, `${WS_B}-inst`)
    expect(h.service.ownerOf(ID_B)).toBe(projectWin)
  })

  it('claiming a project window awaits waitForInitialRows, bounds slow scans, and never rejects on scan error', async () => {
    let primed = false
    const primedHarness = makeHarness([], { initialRowsWaitTimeoutMs: 50 }, async () => {
      primed = true
      primedHarness.rows.push(row(WS_1), row(WS_2))
    })
    const primedRes = await primedHarness.service.claim(
      { kind: 'project', hostId: HOST, repoId: REPO_A },
      'new-window',
      { cause: 'user' }
    )
    expect(primed).toBe(true)
    expect(primedRes.ok).toBe(true)
    const primedWin = primedRes.ok ? primedRes.windowKey : ''
    expect(primedHarness.service.ownerOf(ID_1)).toBe(primedWin)
    expect(primedHarness.service.ownerOf(ID_2)).toBe(primedWin)

    const errorHarness = makeHarness([row(WS_1)], { initialRowsWaitTimeoutMs: 25 }, () =>
      Promise.reject(new Error('ssh scan failed'))
    )
    const failedScanRes = await errorHarness.service.claim(
      { kind: 'project', hostId: HOST, repoId: REPO_A },
      'new-window',
      { cause: 'user' }
    )
    expect(failedScanRes.ok).toBe(true)

    const timeoutHarness = makeHarness(
      [row(WS_1)],
      { initialRowsWaitTimeoutMs: 25 },
      () => new Promise<void>(() => {})
    )
    const timedOutRes = await timeoutHarness.service.claim(
      { kind: 'project', hostId: HOST, repoId: REPO_B },
      'new-window',
      { cause: 'user' }
    )
    expect(timedOutRes.ok).toBe(true)
  })

  it('O1 snapshot carries stable non-shifting windowNumber and parentWindowKey for nested workspace windows', async () => {
    const h = makeHarness([row(WS_1), row(WS_2), row(WS_B, REPO_B)])
    const projRes = await h.service.claim(
      { kind: 'project', hostId: HOST, repoId: REPO_A },
      'new-window',
      { cause: 'user' }
    )
    const projWin = projRes.ok ? projRes.windowKey : ''
    const nestedRes = await h.service.claim(
      { kind: 'workspace', hostId: HOST, workspaceKey: WS_1 },
      'new-window',
      { cause: 'user' }
    )
    const nestedWin = nestedRes.ok ? nestedRes.windowKey : ''
    const otherRes = await h.service.claim(
      { kind: 'workspace', hostId: HOST, workspaceKey: WS_B },
      'new-window',
      { cause: 'user' }
    )
    const otherWin = otherRes.ok ? otherRes.windowKey : ''

    const beforeClose = h.service.claimsSnapshot().claims
    expect(beforeClose.find((c) => c.windowKey === projWin)?.windowNumber).toBe(2)
    expect(beforeClose.find((c) => c.windowKey === nestedWin)).toMatchObject({
      windowNumber: 3,
      parentWindowKey: projWin
    })
    expect(beforeClose.find((c) => c.windowKey === otherWin)?.windowNumber).toBe(4)
    expect(beforeClose.find((c) => c.windowKey === otherWin)?.parentWindowKey).toBeUndefined()

    // Closing Window 2 must NOT shift Window 3 or Window 4's numbers.
    await h.service.release(projWin)
    const afterClose = h.service.claimsSnapshot().claims
    expect(afterClose.find((c) => c.windowKey === nestedWin)?.windowNumber).toBe(3)
    expect(afterClose.find((c) => c.windowKey === nestedWin)?.parentWindowKey).toBeUndefined()
    expect(afterClose.find((c) => c.windowKey === otherWin)?.windowNumber).toBe(4)
  })

  it('a workspace created while its project window is closing stays in main instead of joining the closing window', async () => {
    const h = makeHarness([row(WS_1)])
    const projRes = await h.service.claim(
      { kind: 'project', hostId: HOST, repoId: REPO_A },
      'new-window',
      { cause: 'user' }
    )
    const projWin = projRes.ok ? projRes.windowKey : ''

    h.service.bindPty('pty-1', ID_1)
    h.manualRelease()
    const closingPromise = h.service.handleWindowClosing(projWin, null)
    await flushMicrotasks()

    h.rows.push(row(WS_2))
    h.service.scheduleMembershipReconcile()
    h.service.reconcileNewProjectWorkspacesIfDirty()
    expect(h.service.ownerOf(ID_2)).toBe(MAIN_WINDOW_KEY)

    for (const pending of h.pendingReleases) {
      pending.answer({ transferId: pending.request.transferId, heldInput: {} })
    }
    await closingPromise
    expect(h.service.ownerOf(ID_2)).toBe(MAIN_WINDOW_KEY)
  })

  it('runtime-level: a late initial scan landing after the 300 ms bound reconciles a committed project claim', async () => {
    const repo = {
      id: REPO_A,
      path: '/repos/repo-a',
      displayName: 'repo-a',
      badgeColor: '#3b82f6',
      addedAt: 1
    }
    const store = {
      getRepos: () => [repo],
      getRepo: (id: string) => (id === REPO_A ? repo : undefined),
      getFolderWorkspaces: () => [],
      getAllWorktreeMeta: () => ({}),
      getAllWorktreeLineage: () => ({}),
      getSettings: () => ({}),
      onStateWritten: () => () => {}
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal fake Store for runtime-level ownership scan test.
    const runtime = new OrcaRuntimeService(store as never)

    const live = new Set<string>([MAIN_WINDOW_KEY])
    runtime.windowOwnership.setPorts({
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
          heldInput: {}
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
      persistence: { setWindowPayload: () => {}, clearWindowPayload: () => {} }
    })

    // Hold the first scan open longer than the 300 ms wait bound on the fallback resolvedWorktrees path.
    let resolveScan!: (value: { worktrees: Worktree[] }) => void
    const deferredScan = new Promise<{ worktrees: Worktree[] }>((resolve) => {
      resolveScan = resolve
    })
    const scannedRows = [row(WS_1), row(WS_2)]
    let cachedWorktrees: { worktrees: Worktree[] } | undefined
    vi.spyOn(runtime, 'listResolvedWorktrees').mockImplementation(async () => {
      const result = await deferredScan
      cachedWorktrees = result
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stubbing ResolvedWorktreesResult with worktrees array for ownership scan test.
      return result as never
    })
    // Point resolvedWorktrees.peek() at our controlled cache so waitForInitialRows and refreshFallbackRows observe the slow scan.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reading protected cache helper on runtime instance in test.
    const resolvedCache = (runtime as unknown as { resolvedWorktrees: { peek: () => unknown } })
      .resolvedWorktrees
    vi.spyOn(resolvedCache, 'peek').mockImplementation(() => cachedWorktrees)

    const claimRes = await runtime.windowOwnership.claim(
      { kind: 'project', hostId: HOST, repoId: REPO_A },
      'new-window',
      { cause: 'user' }
    )
    expect(claimRes.ok).toBe(true)
    const projWin = claimRes.ok ? claimRes.windowKey : ''
    // Before the slow scan resolves, the claim committed with no rows yet.
    expect(runtime.windowOwnership.ownerOf(ID_1)).toBe(MAIN_WINDOW_KEY)
    expect(runtime.windowOwnership.ownerOf(ID_2)).toBe(MAIN_WINDOW_KEY)

    // Now the late initial scan resolves; the runtime fallback watch reconciles ownership automatically.
    resolveScan({ worktrees: scannedRows })
    await vi.waitFor(() => {
      expect(runtime.windowOwnership.ownerOf(ID_1)).toBe(projWin)
      expect(runtime.windowOwnership.ownerOf(ID_2)).toBe(projWin)
    })
  })

  it('R1: post-scan restore membership refresh serializes behind queued releases and in-flight claim transfers without overwriting applied owners mid-transfer', async () => {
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

  it('keeps project-window ownership through a temporarily empty catalog refresh, but releases archived rows', async () => {
    const h = makeHarness([row(WS_1), row(WS_2)])
    const projectRes = await h.service.claim(
      { kind: 'project', hostId: HOST, repoId: REPO_A },
      'new-window',
      { cause: 'user' }
    )
    expect(projectRes.ok).toBe(true)
    const projectWin = projectRes.ok ? projectRes.windowKey : ''
    expect(h.service.ownerOf(ID_1)).toBe(projectWin)
    expect(h.service.ownerOf(ID_2)).toBe(projectWin)

    // A refresh briefly omits every worktree row; ownership must not bounce through main.
    h.rows.splice(0)
    await h.service.reconcileMembershipNow()
    expect(h.service.ownerOf(ID_1)).toBe(projectWin)
    expect(h.service.ownerOf(ID_2)).toBe(projectWin)

    h.rows.push(row(WS_1), row(WS_2))
    await h.service.reconcileMembershipNow()
    expect(h.service.ownerOf(ID_1)).toBe(projectWin)
    expect(h.service.ownerOf(ID_2)).toBe(projectWin)

    // An archived row is present in the listing, so it still leaves the project window.
    h.rows.splice(0, h.rows.length, row(WS_1, REPO_A, { isArchived: true }), row(WS_2))
    await h.service.reconcileMembershipNow()
    expect(h.service.ownerOf(ID_1)).toBe(MAIN_WINDOW_KEY)
    expect(h.service.ownerOf(ID_2)).toBe(projectWin)
  })

  it('returns a floating terminal to main when its claim is released from a project window', async () => {
    const h = makeHarness([row(WS_1), row(WS_2)])
    const projectRes = await h.service.claim(
      { kind: 'project', hostId: HOST, repoId: REPO_A },
      'new-window',
      { cause: 'user' }
    )
    expect(projectRes.ok).toBe(true)
    const projectWin = projectRes.ok ? projectRes.windowKey : ''
    const floatingClaim: WindowClaim = {
      kind: 'workspace',
      hostId: HOST,
      workspaceKey: FLOATING_TERMINAL_WORKTREE_ID
    }

    const attachRes = await h.service.claim(
      floatingClaim,
      { windowKey: projectWin },
      { cause: 'user' }
    )
    expect(attachRes).toEqual({ ok: true, windowKey: projectWin })
    expect(h.service.ownerOf(ID_FLOAT)).toBe(projectWin)

    await h.service.release(projectWin, floatingClaim)
    expect(h.service.ownerOf(ID_FLOAT)).toBe(MAIN_WINDOW_KEY)
    expect(h.service.ownerOf(ID_1)).toBe(projectWin)
    expect(h.service.ownerOf(ID_2)).toBe(projectWin)
  })

  it('orders recreation after a queued workspace-gone event so a later omission keeps the project owner', async () => {
    const h = makeHarness([row(WS_1), row(WS_2)])
    const projectRes = await h.service.claim(
      { kind: 'project', hostId: HOST, repoId: REPO_A },
      'new-window',
      { cause: 'user' }
    )
    expect(projectRes.ok).toBe(true)
    const projectWin = projectRes.ok ? projectRes.windowKey : ''
    const wsRes = await h.service.claim(
      { kind: 'workspace', hostId: HOST, workspaceKey: WS_1 },
      'new-window',
      { cause: 'user' }
    )
    expect(wsRes.ok).toBe(true)
    const wsWin = wsRes.ok ? wsRes.windowKey : ''

    // Hold the mutation queue so the older gone event is still waiting when recreation clears the mark.
    h.manualRelease()
    const releaseRun = h.service.release(wsWin)
    await flushMicrotasks()
    expect(h.pendingReleases).toHaveLength(1)

    h.service.itemGone({ kind: 'workspace', hostId: HOST, workspaceKey: WS_1 })
    const recreated = row(WS_1, REPO_A, { instanceId: `${WS_1}-recreated` })
    h.rows.splice(0, h.rows.length, recreated, row(WS_2))
    const createdRun = h.service.reconcileCreatedWorktree(HOST, WS_1, recreated.instanceId)

    const releaseRequest = h.pendingReleases.shift()!
    releaseRequest.answer({ transferId: releaseRequest.request.transferId, heldInput: {} })
    await Promise.all([releaseRun, createdRun])
    await h.service.waitForOwnershipSettled()
    expect(h.service.ownerOf(ID_1)).toBe(projectWin)

    h.rows.splice(0)
    await h.service.reconcileMembershipNow()
    expect(h.service.ownerOf(ID_1)).toBe(projectWin)
  })

  it('keeps an explicit workspace claim when recreation cancels a queued gone event', async () => {
    const h = makeHarness([row(WS_1), row(WS_2)])
    const wsRes = await h.service.claim(
      { kind: 'workspace', hostId: HOST, workspaceKey: WS_1 },
      'new-window',
      { cause: 'user' }
    )
    expect(wsRes.ok).toBe(true)
    const wsWin = wsRes.ok ? wsRes.windowKey : ''
    const initialClaims =
      h.service.claimsSnapshot().claims.find((entry) => entry.windowKey === wsWin)?.claims ?? []
    expect(initialClaims).toContainEqual(
      expect.objectContaining({ kind: 'workspace', hostId: HOST, workspaceKey: WS_1 })
    )

    h.service.itemGone({ kind: 'workspace', hostId: HOST, workspaceKey: WS_1 })
    await h.service.reconcileCreatedWorktree(HOST, WS_1, row(WS_1).instanceId)
    await h.service.waitForOwnershipSettled()

    const claims =
      h.service.claimsSnapshot().claims.find((entry) => entry.windowKey === wsWin)?.claims ?? []
    expect(claims).toContainEqual(
      expect.objectContaining({ kind: 'workspace', hostId: HOST, workspaceKey: WS_1 })
    )
  })

  it('keeps a recreated explicit claim when recreation happens during an in-flight gone quiesce', async () => {
    const h = makeHarness([row(WS_1), row(WS_2)])
    const wsRes = await h.service.claim(
      { kind: 'workspace', hostId: HOST, workspaceKey: WS_1 },
      'new-window',
      { cause: 'user' }
    )
    expect(wsRes.ok).toBe(true)
    const wsWin = wsRes.ok ? wsRes.windowKey : ''

    // Let the gone task consume its token and wait for its source window to quiesce.
    h.manualRelease()
    h.service.itemGone({ kind: 'workspace', hostId: HOST, workspaceKey: WS_1 })
    await flushMicrotasks()
    expect(h.pendingReleases).toHaveLength(1)

    const createdRun = h.service.reconcileCreatedWorktree(HOST, WS_1, row(WS_1).instanceId)
    const releaseRequest = h.pendingReleases.shift()!
    releaseRequest.answer({ transferId: releaseRequest.request.transferId, heldInput: {} })
    await createdRun
    await h.service.waitForOwnershipSettled()

    const claims =
      h.service.claimsSnapshot().claims.find((entry) => entry.windowKey === wsWin)?.claims ?? []
    expect(claims).toContainEqual(
      expect.objectContaining({ kind: 'workspace', hostId: HOST, workspaceKey: WS_1 })
    )
    expect(h.service.ownerOf(ID_1)).toBe(wsWin)
  })

  it('runtime-level: noteWorkspaceCreated forwards recreation even without secondary claims', async () => {
    const repo = {
      id: REPO_A,
      path: '/repos/repo-a',
      displayName: 'repo-a',
      badgeColor: '#3b82f6',
      addedAt: 1
    }
    const store = {
      getRepos: () => [repo],
      getRepo: (id: string) => (id === REPO_A ? repo : undefined),
      getFolderWorkspaces: () => [],
      getAllWorktreeMeta: () => ({}),
      getAllWorktreeLineage: () => ({}),
      getSettings: () => ({}),
      onStateWritten: () => () => {}
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal fake Store for runtime-level ownership call test.
    const runtime = new OrcaRuntimeService(store as never)
    vi.spyOn(runtime.windowOwnership, 'hasSecondaryClaims').mockReturnValue(false)
    const reconcile = vi
      .spyOn(runtime.windowOwnership, 'reconcileCreatedWorktree')
      .mockResolvedValue(undefined)
    const restored = row(WS_1)

    await runtime.noteWorkspaceCreated(restored)

    expect(reconcile).toHaveBeenCalledWith(HOST, WS_1, restored.instanceId)
  })

  it('keeps a restored workspace through a later transient omission after archiving marked it gone', async () => {
    const h = makeHarness([row(WS_1), row(WS_2)])
    const projectRes = await h.service.claim(
      { kind: 'project', hostId: HOST, repoId: REPO_A },
      'new-window',
      { cause: 'user' }
    )
    expect(projectRes.ok).toBe(true)
    const projectWin = projectRes.ok ? projectRes.windowKey : ''

    h.rows.splice(0, h.rows.length, row(WS_1, REPO_A, { isArchived: true }), row(WS_2))
    h.service.itemGone({ kind: 'workspace', hostId: HOST, workspaceKey: WS_1 })
    await h.service.waitForOwnershipSettled()
    expect(h.service.ownerOf(ID_1)).toBe(MAIN_WINDOW_KEY)
    expect(h.service.ownerOf(ID_2)).toBe(projectWin)

    const restored = row(WS_1)
    h.rows.splice(0, h.rows.length, restored, row(WS_2))
    await h.service.reconcileCreatedWorktree(HOST, WS_1, restored.instanceId)
    expect(h.service.ownerOf(ID_1)).toBe(projectWin)

    h.rows.splice(0)
    await h.service.reconcileMembershipNow()
    expect(h.service.ownerOf(ID_1)).toBe(projectWin)
    expect(h.service.ownerOf(ID_2)).toBe(projectWin)
  })

  it('releases a confirmed-gone workspace from its project window without dropping the project claim', async () => {
    const h = makeHarness([row(WS_1), row(WS_2)])
    const projectRes = await h.service.claim(
      { kind: 'project', hostId: HOST, repoId: REPO_A },
      'new-window',
      { cause: 'user' }
    )
    expect(projectRes.ok).toBe(true)
    const projectWin = projectRes.ok ? projectRes.windowKey : ''
    expect(h.service.ownerOf(ID_1)).toBe(projectWin)
    expect(h.service.ownerOf(ID_2)).toBe(projectWin)

    h.rows.splice(0, 1)
    h.service.itemGone({ kind: 'workspace', hostId: HOST, workspaceKey: WS_1 })
    await h.service.waitForOwnershipSettled()
    expect(h.service.ownerOf(ID_1)).toBe(MAIN_WINDOW_KEY)
    expect(h.service.ownerOf(ID_2)).toBe(projectWin)
    const projectClaims = h.service
      .claimsSnapshot()
      .claims.find((entry) => entry.windowKey === projectWin)
    expect(projectClaims?.claims).toContainEqual({
      kind: 'project',
      hostId: HOST,
      repoId: REPO_A
    })

    // Repeated refreshes must not resurrect the deleted workspace under its old project window.
    await h.service.reconcileMembershipNow()
    expect(h.service.ownerOf(ID_1)).toBe(MAIN_WINDOW_KEY)
    expect(h.service.ownerOf(ID_2)).toBe(projectWin)

    // Re-creating the same workspace identity clears the gone mark, so transient omissions retain again.
    h.rows.push(row(WS_1, REPO_A, { instanceId: `${WS_1}-recreated` }))
    await h.service.reconcileCreatedWorktree(HOST, WS_1, `${WS_1}-recreated`)
    await h.service.reconcileMembershipNow()
    expect(h.service.ownerOf(ID_1)).toBe(projectWin)
    h.rows.splice(0)
    await h.service.reconcileMembershipNow()
    expect(h.service.ownerOf(ID_1)).toBe(projectWin)
    expect(h.service.ownerOf(ID_2)).toBe(projectWin)
  })
})
