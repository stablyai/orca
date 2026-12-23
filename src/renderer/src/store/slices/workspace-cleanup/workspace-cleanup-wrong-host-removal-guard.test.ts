/** Route cleanup to the confirmed host, replacing #14731’s blanket refusal (STA-4343). Real per-host temp directories and destructive transport fakes prove exactly the confirmed copy is removed; neither deleting none nor deleting all can pass. */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

const NOW = 1_700_000_000_000
const HOST_A_HOST_ID: ExecutionHostId = 'local'
const HOST_B_HOST_ID: ExecutionHostId = 'ssh:ssh-1'

const mockApi = {
  worktrees: {
    remove: vi.fn(),
    forgetLocal: vi.fn().mockResolvedValue({ ok: false, error: 'unused in this scenario' })
  },
  hooks: {
    check: vi.fn().mockResolvedValue({ hasHooks: false, hooks: null, mayNeedUpdate: false })
  },
  workspaceCleanup: {
    scan: vi.fn(),
    dismiss: vi.fn().mockResolvedValue(undefined),
    clearDismissals: vi.fn().mockResolvedValue(undefined),
    recordRemovalSnapshotPrune: vi.fn().mockResolvedValue(undefined)
  },
  pty: { kill: vi.fn().mockResolvedValue(undefined) },
  runtimeEnvironments: { call: vi.fn().mockResolvedValue({ ok: true, result: {} } as never) },
  ephemeralVm: {
    listRuntimes: vi.fn().mockResolvedValue([]),
    cleanup: vi.fn().mockResolvedValue({})
  }
}

// @ts-expect-error -- minimal window.api stub for the store under test
globalThis.window = { api: mockApi }

import { createTestStore, seedStore } from '../../testing/app-store-test-fixture'
import { makeWorktree } from '../worktrees/worktree.test-fixture'
import { resetAuthoritativelyRemovedWorktreeMemoryForTests } from '../worktrees/listing/authoritative-worktree-removal-memory'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import type { AppState } from '../../types'
import type {
  WorkspaceCleanupBlocker,
  WorkspaceCleanupCandidate,
  WorkspaceCleanupScanResult
} from '../../../../../shared/workspace-cleanup/workspace-cleanup'

const WORKTREE_ID = 'repo1::/shared/workspace/path'
const WORKTREE_PATH = '/shared/workspace/path'
const FIRST_WORKTREE_ID = 'repo1::/first/very-long-workspace/path'

/** Dirty candidates exercise actual force removal; owner routing must remain correct on that least-rechecked path. */
function makeHostCandidate(
  executionHostId: ExecutionHostId | undefined,
  connectionId: string | null = executionHostId === HOST_B_HOST_ID ? 'ssh-1' : null,
  worktreeId = WORKTREE_ID,
  force = false
): WorkspaceCleanupCandidate {
  const workspacePath = worktreeId.slice(worktreeId.indexOf('::') + 2)
  return {
    worktreeId,
    repoId: 'repo1',
    repoName: 'Repo 1',
    connectionId,
    ...(executionHostId ? { executionHostId } : {}),
    displayName: 'shared-workspace',
    branch: 'old-branch',
    path: workspacePath,
    reasons: ['inactive'],
    blockers: force ? ['dirty-files'] : [],
    lastActivityAt: NOW - 30 * 24 * 60 * 60 * 1000,
    localContext: {
      terminalTabCount: 0,
      cleanEditorTabCount: 0,
      browserTabCount: 0,
      diffCommentCount: 0,
      newestDiffCommentAt: null,
      finishedAgentCount: 0
    },
    git: { clean: !force, upstreamAhead: 0, upstreamBehind: 0, checkedAt: NOW },
    fingerprint: `fingerprint-${executionHostId ?? 'unqualified'}${force ? '-force' : ''}`
  }
}

type HostDirectories = {
  hostARoot: string
  hostBRoot: string
  hostAMarkerPath: string
  hostBMarkerPath: string
}

const hostDirCleanup: (() => void)[] = []

/** Maps a workspace id onto a per-host temp directory; Windows ids keep their shape. */
function toHostRelativePath(worktreeId: string): string {
  return worktreeId
    .slice(worktreeId.indexOf('::') + 2)
    .replace(/^[a-zA-Z]:/, '')
    .split(/[/\\]+/)
    .filter((segment) => segment.length > 0)
    .join(path.sep)
}

function createHostDirectories(): HostDirectories {
  const hostARoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sta4343-guard-host-a-'))
  const hostBRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sta4343-guard-host-b-'))
  hostDirCleanup.push(() => {
    fs.rmSync(hostARoot, { recursive: true, force: true })
    fs.rmSync(hostBRoot, { recursive: true, force: true })
  })
  const relativePath = toHostRelativePath(WORKTREE_ID)
  const hostAWorktreeDir = path.join(hostARoot, relativePath)
  const hostBWorktreeDir = path.join(hostBRoot, relativePath)
  fs.mkdirSync(hostAWorktreeDir, { recursive: true })
  fs.mkdirSync(hostBWorktreeDir, { recursive: true })
  const hostAMarkerPath = path.join(hostAWorktreeDir, 'HOST_A_MARKER')
  const hostBMarkerPath = path.join(hostBWorktreeDir, 'HOST_B_MARKER')
  fs.writeFileSync(hostAMarkerPath, 'uncommitted-data-on-host-a')
  fs.writeFileSync(hostBMarkerPath, 'uncommitted-data-on-host-b')
  return { hostARoot, hostBRoot, hostAMarkerPath, hostBMarkerPath }
}

/** Deletes for real on whichever host the removal is routed to. */
function installRemovalTransport(
  hostRootsByHostId: Record<string, string>,
  routedHostIds: string[],
  routedForce?: boolean[]
): void {
  mockApi.worktrees.remove.mockImplementation(
    async (args: { worktreeId: string; hostId?: string; force?: boolean }) => {
      routedHostIds.push(args.hostId ?? '<missing>')
      routedForce?.push(args.force === true)
      const hostRoot = args.hostId ? hostRootsByHostId[args.hostId] : undefined
      if (hostRoot) {
        fs.rmSync(path.join(hostRoot, toHostRelativePath(args.worktreeId)), {
          recursive: true,
          force: true
        })
      }
      return { ok: true }
    }
  )
}

function seedScan(candidates: readonly WorkspaceCleanupCandidate[]): void {
  mockApi.workspaceCleanup.scan.mockResolvedValue({
    scannedAt: NOW,
    candidates: [...candidates],
    errors: []
  } satisfies WorkspaceCleanupScanResult)
}

beforeEach(() => {
  resetAuthoritativelyRemovedWorktreeMemoryForTests()
  clearRuntimeCompatibilityCache()
  replaceRuntimeEnvironmentRevisions([])
})

afterEach(() => {
  vi.clearAllMocks()
  mockApi.runtimeEnvironments.call.mockReset().mockResolvedValue({ ok: true, result: {} })
  clearRuntimeCompatibilityCache()
  replaceRuntimeEnvironmentRevisions([])
  for (const cleanup of hostDirCleanup.splice(0)) {
    cleanup()
  }
})

describe('STA-4343: cleanup deletes on the confirmed host, never the active one', () => {
  it('keeps routing to the confirmed host after an earlier removal changes the active one', async () => {
    const hosts = createHostDirectories()
    const routedHostIds: string[] = []
    installRemovalTransport(
      { [HOST_A_HOST_ID]: hosts.hostARoot, [HOST_B_HOST_ID]: hosts.hostBRoot },
      routedHostIds
    )
    const firstCandidate = makeHostCandidate(HOST_A_HOST_ID, null, FIRST_WORKTREE_ID)
    const secondCandidate = makeHostCandidate(HOST_A_HOST_ID)
    seedScan([firstCandidate, secondCandidate])

    const store = createTestStore()
    const firstWorktree = makeWorktree({
      id: FIRST_WORKTREE_ID,
      repoId: 'repo1',
      path: '/first/very-long-workspace/path',
      hostId: HOST_A_HOST_ID
    })
    const secondHostAWorktree = makeWorktree({
      id: WORKTREE_ID,
      repoId: 'repo1',
      path: WORKTREE_PATH,
      hostId: HOST_A_HOST_ID
    })
    const secondHostBWorktree = makeWorktree({
      id: WORKTREE_ID,
      repoId: 'repo1',
      path: WORKTREE_PATH,
      hostId: HOST_B_HOST_ID
    })
    seedStore(store, {
      worktreesByRepo: { repo1: [firstWorktree, secondHostAWorktree] }
    } as Partial<AppState>)
    const originalRemoveWorktree = store.getState().removeWorktree
    store.setState({
      removeWorktree: vi.fn(async (...args: Parameters<typeof originalRemoveWorktree>) => {
        const result = await originalRemoveWorktree(...args)
        if (args[0].id === FIRST_WORKTREE_ID) {
          store.setState({
            activeWorktreeId: WORKTREE_ID,
            activeWorkspaceExecutionHostId: HOST_B_HOST_ID,
            worktreesByRepo: { repo1: [secondHostAWorktree, secondHostBWorktree] }
          })
        }
        return result
      })
    })

    const removal = await store
      .getState()
      .removeWorkspaceCleanupCandidates([FIRST_WORKTREE_ID, WORKTREE_ID], {
        approvedCandidates: [firstCandidate, secondCandidate]
      })

    // Changing focus mid-batch must not retarget the second confirmed host-A removal.
    expect(fs.existsSync(hosts.hostBMarkerPath), 'newly active host B must survive').toBe(true)
    expect(fs.existsSync(hosts.hostAMarkerPath), "confirmed host A's row must be gone").toBe(false)
    expect(routedHostIds).toEqual([HOST_A_HOST_ID, HOST_A_HOST_ID])
    expect(removal.removedIds).toEqual([FIRST_WORKTREE_ID, WORKTREE_ID])
    expect(removal.failures).toEqual([])
  })

  it('keeps a replacement checkout visible and reports it as not removed', async () => {
    const candidate = makeHostCandidate(HOST_A_HOST_ID, null)
    seedScan([candidate])
    const store = createTestStore()
    const worktree = makeWorktree({
      id: WORKTREE_ID,
      repoId: 'repo1',
      path: WORKTREE_PATH,
      hostId: HOST_A_HOST_ID
    })
    const initialCleanupState = {
      worktreesByRepo: { repo1: [worktree] },
      workspaceCleanupScan: { scannedAt: NOW, candidates: [candidate], errors: [] },
      workspaceCleanupDismissals: {
        [candidate.fingerprint]: {
          worktreeId: WORKTREE_ID,
          fingerprint: candidate.fingerprint,
          dismissedAt: NOW,
          classifierVersion: 2
        }
      },
      workspaceCleanupViewedCandidates: {
        [WORKTREE_ID]: { viewedAt: NOW, fingerprint: candidate.fingerprint }
      }
    } satisfies Partial<AppState>
    seedStore(store, initialCleanupState)
    store.setState({
      removeWorktree: vi.fn().mockResolvedValue({ ok: true, replacementCheckoutAtPath: true })
    })

    const removal = await store
      .getState()
      .removeWorkspaceCleanupCandidates([WORKTREE_ID], { approvedCandidates: [candidate] })

    expect(removal.removedIds).toEqual([])
    expect(removal.removedIdentities).toEqual([])
    expect(removal.failures).toEqual([])
    expect(removal.keptReplacementFolders).toEqual([
      expect.objectContaining({
        worktreeId: WORKTREE_ID,
        displayName: candidate.displayName
      })
    ])
    expect(store.getState().workspaceCleanupScan?.candidates).toEqual([candidate])
    expect(store.getState().workspaceCleanupDismissals).toHaveProperty(candidate.fingerprint)
    expect(store.getState().workspaceCleanupViewedCandidates).toEqual({
      [WORKTREE_ID]: { viewedAt: NOW, fingerprint: candidate.fingerprint }
    })
    expect(mockApi.workspaceCleanup.dismiss).not.toHaveBeenCalled()
  })

  it('asks again when another repo of a multi-repo workspace gains uncommitted work after approval', async () => {
    const dirty = makeHostCandidate(HOST_A_HOST_ID, null, WORKTREE_ID, true)
    const withDirtyRepo = (repo: 'web' | 'api'): WorkspaceCleanupCandidate => ({
      ...dirty,
      git: { ...dirty.git, blockersByRepo: { web: [], api: [], [repo]: ['dirty-files'] } }
    })
    const store = createTestStore()
    const removeWorktree = vi.fn().mockResolvedValue({ ok: true })
    store.setState({ removeWorktree })
    const removeApproved = async (current: WorkspaceCleanupCandidate) => {
      mockApi.workspaceCleanup.scan.mockResolvedValueOnce({
        scannedAt: NOW,
        candidates: [current],
        errors: []
      })
      const { failures } = await store.getState().removeWorkspaceCleanupCandidates([WORKTREE_ID], {
        approvedCandidates: [withDirtyRepo('web')]
      })
      return failures.map(({ reasonCode }) => reasonCode)
    }
    expect(await removeApproved(withDirtyRepo('api'))).toEqual(['changed-since-confirmation'])
    expect(removeWorktree).not.toHaveBeenCalled()
    expect(await removeApproved(withDirtyRepo('web'))).toEqual([])
  })

  it('rechecks a multi-repo workspace that waited behind another delete before forcing it', async () => {
    const first = makeHostCandidate(HOST_A_HOST_ID, null, FIRST_WORKTREE_ID)
    const dirty = makeHostCandidate(HOST_A_HOST_ID, null, WORKTREE_ID, true)
    const waiting = (web: WorkspaceCleanupBlocker[], api: WorkspaceCleanupBlocker[]) => ({
      ...dirty,
      git: { ...dirty.git, blockersByRepo: { web, api } }
    })
    const approved = [first, waiting(['dirty-files'], [])]
    const scanOf = (candidates: WorkspaceCleanupCandidate[]) => ({
      scannedAt: NOW,
      candidates,
      errors: []
    })
    const store = createTestStore()
    store.setState({ removeWorktree: vi.fn().mockResolvedValue({ ok: true }) })
    mockApi.workspaceCleanup.scan
      .mockResolvedValueOnce(scanOf(approved))
      .mockResolvedValueOnce(scanOf([waiting(['dirty-files'], ['dirty-files'])]))
    const result = await store
      .getState()
      .removeWorkspaceCleanupCandidates([FIRST_WORKTREE_ID, WORKTREE_ID], {
        approvedCandidates: approved
      })
    expect(result.removedIds).toEqual([FIRST_WORKTREE_ID])
    expect(result.failures.map(({ reasonCode }) => reasonCode)).toEqual([
      'changed-since-confirmation'
    ])
  })

  it('allows verified absent prunable rows through preflight and rejects reappeared checkouts on preflight', async () => {
    const base = makeHostCandidate(HOST_A_HOST_ID, null, WORKTREE_ID, false)
    const missingCandidate: WorkspaceCleanupCandidate = {
      ...base,
      git: {
        clean: true,
        upstreamAhead: null,
        upstreamBehind: null,
        checkedAt: NOW,
        dirtyFileCount: 0,
        missingCheckout: true
      }
    }
    const reappearedCandidate: WorkspaceCleanupCandidate = {
      ...base,
      git: { clean: true, upstreamAhead: 0, upstreamBehind: 0, checkedAt: NOW }
    }
    const scanOf = (candidate: WorkspaceCleanupCandidate): WorkspaceCleanupScanResult => ({
      scannedAt: NOW,
      candidates: [candidate],
      errors: []
    })
    const store = createTestStore()
    const removeWorktreeSpy = vi.fn().mockResolvedValue({
      ok: true,
      preservedBranch: { branchName: 'old-branch', head: 'abc123' }
    })
    seedStore(store, { workspaceCleanupScan: scanOf(missingCandidate) })
    store.setState({ removeWorktree: removeWorktreeSpy })

    mockApi.workspaceCleanup.scan.mockResolvedValueOnce(scanOf(missingCandidate))
    const okRemoval = await store
      .getState()
      .removeWorkspaceCleanupCandidates([WORKTREE_ID], { approvedCandidates: [missingCandidate] })
    expect(okRemoval).toMatchObject({ failures: [], removedIds: [WORKTREE_ID] })

    mockApi.workspaceCleanup.scan.mockResolvedValueOnce(scanOf(reappearedCandidate))
    const escalated = await store
      .getState()
      .removeWorkspaceCleanupCandidates([WORKTREE_ID], { approvedCandidates: [missingCandidate] })
    expect(escalated.removedIds).toEqual([])
    expect(escalated.failures).toEqual([
      expect.objectContaining({
        worktreeId: WORKTREE_ID,
        message: 'Workspace changed after confirmation. Refresh to review it before removing.'
      })
    ])
  })

  it('classifies an older paired server missing host-qualified removal as update-required only when host and pairing identity are verified', async () => {
    const PAIRED_ENV_ID = 'env-old'
    const PAIRED_HOST_ID: ExecutionHostId = `runtime:${PAIRED_ENV_ID}`
    const pairedCandidate = makeHostCandidate(PAIRED_HOST_ID, null)
    const scanOnlyLocalTwin = makeHostCandidate(HOST_A_HOST_ID, null)
    const pairedWorktree = makeWorktree({
      id: WORKTREE_ID,
      repoId: 'repo1',
      path: WORKTREE_PATH,
      hostId: PAIRED_HOST_ID,
      runtimeOwnerEnvironmentId: PAIRED_ENV_ID
    })

    const setupPairedScenario = (options: {
      registerPairing: boolean
    }): { store: ReturnType<typeof createTestStore>; rmCalls: unknown[] } => {
      clearRuntimeCompatibilityCache()
      replaceRuntimeEnvironmentRevisions(
        options.registerPairing ? [{ id: PAIRED_ENV_ID, createdAt: NOW, pairingRevision: 1 }] : []
      )
      seedScan([pairedCandidate, scanOnlyLocalTwin])
      const rmCalls: unknown[] = []
      mockApi.runtimeEnvironments.call.mockImplementation(
        async (request: { method: string; params?: unknown }) => {
          if (request.method === 'status.get') {
            return {
              ok: true,
              result: {
                protocolVersion: RUNTIME_PROTOCOL_VERSION,
                runtimeId: 'rt-paired-1',
                capabilities: []
              }
            }
          }
          if (request.method === 'worktree.rm') {
            rmCalls.push(request.params)
            return { ok: true, result: {} }
          }
          return { ok: true, result: {} }
        }
      )
      const store = createTestStore()
      const seedState: Partial<AppState> = {
        // Only the paired server's row is in the catalog; the local twin is known only to the cleanup scan.
        worktreesByRepo: { repo1: [pairedWorktree] },
        workspaceCleanupScan: {
          scannedAt: NOW,
          candidates: [pairedCandidate, scanOnlyLocalTwin],
          errors: []
        },
        runtimeEnvironments: [
          {
            id: PAIRED_ENV_ID,
            name: 'devbox',
            createdAt: NOW,
            updatedAt: NOW,
            lastUsedAt: NOW,
            runtimeId: 'rt-paired-1',
            endpoints: [],
            preferredEndpointId: 'ep-1'
          }
        ]
      }
      seedStore(store, seedState)
      return { store, rmCalls }
    }

    // Verified pairing on an older server lacking host-qualified removal: refuses fail-closed and classifies as update required.
    const verifiedOld = setupPairedScenario({ registerPairing: true })
    const verifiedOldResult = await verifiedOld.store
      .getState()
      .removeWorkspaceCleanupCandidates([WORKTREE_ID], { approvedCandidates: [pairedCandidate] })
    expect(verifiedOld.rmCalls).toEqual([])
    expect(verifiedOldResult.removedIds).toEqual([])
    expect(verifiedOldResult.failures).toEqual([
      expect.objectContaining({
        worktreeId: WORKTREE_ID,
        executionHostId: PAIRED_HOST_ID,
        reasonCode: 'paired-server-update-required'
      })
    ])

    // Unconfirmed host or missing pairing revision: refuses fail-closed as a host collision, never blaming server version.
    const unconfirmed = setupPairedScenario({ registerPairing: true })
    const unconfirmedResult = await unconfirmed.store
      .getState()
      .removeWorktree({ id: WORKTREE_ID, executionHostId: null }, false)
    expect(unconfirmed.rmCalls).toEqual([])
    expect(unconfirmedResult.ok).toBe(false)
    if (!unconfirmedResult.ok) {
      expect(unconfirmedResult.reasonCode).toBeUndefined()
    }

    const unregistered = setupPairedScenario({ registerPairing: false })
    const unregisteredResult = await unregistered.store
      .getState()
      .removeWorkspaceCleanupCandidates([WORKTREE_ID], { approvedCandidates: [pairedCandidate] })
    expect(unregistered.rmCalls).toEqual([])
    expect(unregisteredResult.removedIds).toEqual([])
    expect(unregisteredResult.failures).toHaveLength(1)
    expect(unregisteredResult.failures[0].reasonCode).toBeUndefined()
  })
})

import '@/components/native-chat/drafts/native-chat-draft-reset'
import '@/components/native-chat/drafts/native-chat-launch-draft-source'
import '@/components/native-chat/drafts/native-chat-composer-draft-store'
import '@/components/native-chat/drafts/native-chat-composer-draft-load'
import '@/components/native-chat/drafts/native-chat-composer-draft-persistence'
import '@/components/native-chat/attachments/chips/native-chat-pending-attachment-cache'

import '@/components/native-chat/drafts/native-chat-composer-draft-storage'
