// Perf contract (PR #63447 scale audit, persistence #3 + ipc-protocol #4): batch claim validation
// called catalog.findWorkspaceRow per item, rebuilding unfiltered local + paired rows K times.
// Building one host-qualified row map per validation pass keeps validation catalog reads at 1.

import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  type WindowClaim,
  type WorkspaceWindowClaim
} from '../../../shared/window-ownership/window-claims'
import type { PairedServerRowsProducer } from '../sidebar-inputs/workspace-rows/paired-server-rows-producer'
import type { WorkspaceRowsProducer } from '../sidebar-inputs/workspace-rows/workspace-rows-producer'
import type { ResolvedWorktree } from '../workspaces/catalog/runtime-worktree-path-identity'
import { createRuntimeWindowOwnershipCatalog } from './runtime-window-ownership-catalog'
import { WindowOwnershipState } from './window-ownership-state'
import { executeWindowClaimBatch } from './window-ownership-transfer-batch'
import {
  createNoopWindowOwnershipPorts,
  mergeWindowOwnershipPorts
} from './window-ownership-validation'

const PAIRED_HOST: ExecutionHostId = 'runtime:env-paired'
const LOCAL_ROW_COUNT = 100
const PAIRED_ROW_COUNT = 50
const BATCH_SIZE = 25

function makeLocalWorktree(i: number, isArchived = false): ResolvedWorktree {
  const id = `repo-local::/work/local-${i}`
  const path = `/work/local-${i}`
  const branch = `branch-${i}`
  return {
    id,
    repoId: 'repo-local',
    hostId: LOCAL_EXECUTION_HOST_ID,
    path,
    head: '',
    branch,
    isBare: false,
    isMainWorktree: i === 0,
    displayName: `local-${i}`,
    comment: '',
    linkedIssue: null,
    linkedLinearIssue: null,
    linkedPR: null,
    isArchived,
    isUnread: false,
    isPinned: false,
    sortOrder: i,
    lastActivityAt: 0,
    instanceId: `inst-local-${i}`,
    parentWorktreeId: null,
    childWorktreeIds: [],
    lineage: null,
    git: { path, head: '', branch, isBare: false, isMainWorktree: i === 0 }
  }
}

function makePairedRow(i: number) {
  return {
    worktreeId: `repo-paired::/remote/paired-${i}`,
    repoId: 'repo-paired',
    path: `/remote/paired-${i}`,
    branch: `paired-${i}`,
    displayName: `paired-${i}`,
    isMainWorktree: i === 0,
    isArchived: false,
    instanceId: `inst-paired-${i}`
  }
}

function wsClaim(hostId: ExecutionHostId, workspaceKey: string): WorkspaceWindowClaim {
  return { kind: 'workspace', hostId, workspaceKey }
}

describe('executeWindowClaimBatch catalog build scale contract (persistence #3 + ipc-protocol #4)', () => {
  it('builds the workspace row catalog once per synchronous validation pass for a 25-item batch', async () => {
    const localRows: ResolvedWorktree[] = []
    for (let i = 0; i < LOCAL_ROW_COUNT; i++) {
      localRows.push(makeLocalWorktree(i, i >= 75))
    }
    const pairedRows = Array.from({ length: PAIRED_ROW_COUNT }, (_, i) => makePairedRow(i))

    let localReads = 0
    let pairedSnapshots = 0

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double exposes only resolvedWorktrees read by catalog
    const workspaceRows = {
      resolvedWorktrees: () => {
        localReads++
        return localRows
      }
    } as unknown as WorkspaceRowsProducer

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double exposes only peekSnapshot read by catalog
    const pairedServerRows = {
      peekSnapshot: () => {
        pairedSnapshots++
        return {
          servers: [{ hostId: PAIRED_HOST, rows: pairedRows }]
        }
      }
    } as unknown as PairedServerRowsProducer

    const catalog = createRuntimeWindowOwnershipCatalog({
      getStore: () => null,
      getWorkspaceRows: () => workspaceRows,
      getPairedServerRows: () => pairedServerRows,
      getCachedResolvedWorktrees: () => localRows,
      getOwnInstallationId: () => 'install-local'
    })

    const liveWindows = new Set<string>([MAIN_WINDOW_KEY])
    let localReadsAtOpen = -1
    let pairedSnapshotsAtOpen = -1
    let openedClaims: readonly WindowClaim[] = []

    const ports = mergeWindowOwnershipPorts(createNoopWindowOwnershipPorts(), {
      catalog,
      windows: {
        ...createNoopWindowOwnershipPorts().windows,
        isLive: (key) => liveWindows.has(key),
        isReady: (key) => liveWindows.has(key),
        openWindow: (req) => {
          localReadsAtOpen = localReads
          pairedSnapshotsAtOpen = pairedSnapshots
          openedClaims = req.claims ?? [req.primaryClaim]
          liveWindows.add(req.windowKey)
          return true
        },
        waitUntilReady: async () => true,
        requestRelease: async (_win, req) => ({
          transferId: req.transferId,
          heldInput: {}
        }),
        listRegisteredWindowKeys: () => [...liveWindows]
      }
    })

    // 1. All-archived 25-item batch fails during validation with exactly 1 catalog build (was 25).
    const archivedItems = Array.from({ length: BATCH_SIZE }, (_, i) =>
      wsClaim(LOCAL_EXECUTION_HOST_ID, `repo-local::/work/local-${75 + i}`)
    )
    const state = new WindowOwnershipState()
    const refused = await executeWindowClaimBatch({
      state,
      ports,
      items: archivedItems,
      target: 'new-window',
      opts: { cause: 'user' },
      targetReadyTimeoutMs: 1_000,
      quiesceTimeoutMs: 1_000
    })
    expect(refused).toEqual({ ok: false, code: 'workspace_archived' })
    expect(localReads).toBe(1)
    expect(pairedSnapshots).toBe(1)

    // 2. Valid 25-item mixed local + paired batch builds catalog once for validation + 2 for plan/mutation before openWindow (was 27).
    localReads = 0
    pairedSnapshots = 0
    const mixedItems: WorkspaceWindowClaim[] = [
      ...Array.from({ length: 15 }, (_, i) =>
        wsClaim(LOCAL_EXECUTION_HOST_ID, `repo-local::/work/local-${i}`)
      ),
      ...Array.from({ length: 10 }, (_, i) =>
        wsClaim(PAIRED_HOST, `repo-paired::/remote/paired-${i}`)
      )
    ]
    const result = await executeWindowClaimBatch({
      state,
      ports,
      items: mixedItems,
      target: 'new-window',
      opts: { cause: 'user' },
      targetReadyTimeoutMs: 1_000,
      quiesceTimeoutMs: 1_000
    })
    expect(result.ok).toBe(true)
    expect(openedClaims).toHaveLength(BATCH_SIZE)
    expect(localReadsAtOpen).toBe(3)
    expect(pairedSnapshotsAtOpen).toBe(3)
  })
})
