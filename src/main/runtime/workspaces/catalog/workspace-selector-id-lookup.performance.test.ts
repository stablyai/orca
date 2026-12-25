// Perf contract (PR #59519 / #56894): high-rate mobile browser.mouseWheel RPCs resolve explicit
// `id:` selectors against a warm RuntimeResolvedWorktreeCache snapshot. Guards O(1) indexed id
// lookups at N=750 and N=7,500 while preserving ambiguity detection, host scoping, normalized
// alias fallback, and SSH metadata fallback.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as worktreeId from '../../../../shared/worktree/id'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import type { AgentBrowserBridge } from '../../../browser/agent-browser/agent-browser-bridge'
import { RuntimeBrowserCommands } from '../../browser/commands/browser-commands'
import { setRuntimeBrowserCommandsFactory } from '../../browser/installation/runtime-browser-commands-factory'
import { invalidateWorktreeCatalogForRepo } from '../../../workspaces/catalog/repo-worktree-catalog-owner'
import { setWorktreeCatalogRouteResolver } from '../../../workspaces/catalog/repo-worktree-catalog-route'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { RuntimeResolvedWorktreeCache } from './runtime-resolved-worktree-cache'
import type { ResolvedWorktree } from './runtime-worktree-path-identity'

const { scanLocalRepoWorktreesForResolution } = vi.hoisted(() => ({
  scanLocalRepoWorktreesForResolution: vi.fn()
}))

vi.mock('./repo-worktree-resolution-scan', () => ({
  scanLocalRepoWorktreesForResolution
}))

const REPO: Repo = {
  id: 'repo-perf',
  path: '/repos/app',
  displayName: 'app',
  badgeColor: '#000',
  addedAt: 1,
  kind: 'git'
}

const SSH_HOST: ExecutionHostId = 'ssh:remote-box'

function makeCheckouts(count: number): GitWorktreeInfo[] {
  return Array.from({ length: count }, (_, index) => ({
    path: `/repos/app/wt-${index}`,
    head: '1234567890abcdef1234567890abcdef12345678',
    branch: `refs/heads/topic-${index}`,
    isBare: false,
    isMainWorktree: index === 0
  }))
}

function makeBridge(mouseWheel: ReturnType<typeof vi.fn>): AgentBrowserBridge {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: browserMouseWheel without a page id only queries tab/route state and dispatches mouseWheel.
  return {
    mouseWheel,
    getRegisteredTabs: () => [],
    getRegisteredPageWebContentsId: () => undefined,
    getActivePageId: () => undefined,
    getRoutedPageId: () => null
  } as unknown as AgentBrowserBridge
}

function makeWorktreeMeta(
  overrides: Partial<{ displayName: string; hostId: ExecutionHostId }> = {}
) {
  return {
    displayName: overrides.displayName ?? '',
    comment: '',
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    isArchived: false,
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    lastActivityAt: 1,
    ...(overrides.hostId ? { hostId: overrides.hostId } : {})
  }
}

describe('warm-catalog explicit id selector performance contract', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(10_000)
    setWorktreeCatalogRouteResolver(null)
    setRuntimeBrowserCommandsFactory((host) => new RuntimeBrowserCommands(host))
    invalidateWorktreeCatalogForRepo(REPO.id)
    scanLocalRepoWorktreesForResolution.mockReset()
  })

  afterEach(() => {
    setRuntimeBrowserCommandsFactory(null)
    vi.useRealTimers()
  })

  it.each([750, 7_500])(
    'resolves warm exact and normalized id selectors in O(1) across %i worktrees via browserMouseWheel',
    async (count) => {
      scanLocalRepoWorktreesForResolution.mockResolvedValue({
        ok: true,
        worktrees: makeCheckouts(count)
      })
      const runtime = new OrcaRuntimeService(
        partialRuntimeStore({
          getProjects: () => [],
          getRepos: () => [REPO],
          getRepo: (id) => (id === REPO.id ? REPO : undefined),
          setWorktreeMeta: (_id, patch) => makeWorktreeMeta(patch)
        })
      )
      const mouseWheel = vi.fn().mockResolvedValue({ ok: true })
      runtime.setAgentBrowserBridge(makeBridge(mouseWheel))
      try {
        // Warm the real RuntimeResolvedWorktreeCache through a public catalog consumer.
        await runtime.readAgentWorkspaceSet('nonexistent-bot')

        const targetId = `${REPO.id}::/repos/app/wt-${count - 1}`
        const aliasSelector = `id:${targetId}/`

        // Warm exact id lookups dispatch without invoking worktreeIdentityKey normalization.
        const idNorms = vi.spyOn(worktreeId, 'worktreeIdentityKey')
        try {
          for (let i = 0; i < 5; i += 1) {
            await runtime.browserMouseWheel({ worktree: `id:${targetId}`, dy: 24 })
          }
          expect(mouseWheel).toHaveBeenCalledTimes(5)
          expect(mouseWheel).toHaveBeenLastCalledWith(
            24,
            undefined,
            targetId,
            undefined,
            undefined,
            undefined
          )
          expect(idNorms.mock.calls.length).toBe(0)

          // First normalized-alias miss lazily indexes once; repeated alias lookups stay O(1) across all 3 resolution sites per RPC.
          await runtime.browserMouseWheel({ worktree: aliasSelector, dy: 12 })
          idNorms.mockClear()
          for (let i = 0; i < 5; i += 1) {
            await runtime.browserMouseWheel({ worktree: aliasSelector, dy: 12 })
          }
          expect(idNorms.mock.calls.length).toBeGreaterThan(0)
          expect(idNorms.mock.calls.length).toBeLessThanOrEqual(15)
        } finally {
          idNorms.mockRestore()
        }
      } finally {
        runtime.setAgentBrowserBridge(null)
      }
    }
  )

  it.each([750, 7_500])(
    'indexes published rows once and visits O(1) rows per matchById across %i worktrees while preserving ambiguity and host-scoped aliases',
    async (count) => {
      const cache = new RuntimeResolvedWorktreeCache()
      let rowReads = 0
      const worktrees = Array.from({ length: count }, (_, index) => {
        const id = `${REPO.id}::/repos/app/wt-${index}`
        const hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: matchById only inspects id, hostId, and optional identity.executionHostId.
        return {
          get id() {
            rowReads += 1
            return id
          },
          get hostId() {
            rowReads += 1
            return hostId
          }
        } as unknown as ResolvedWorktree
      })

      // Duplicate exact id on a second host plus a host-scoped normalized alias.
      const sharedId = `${REPO.id}::/repos/app/wt-${count - 1}`
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal row shape for host-scoped ambiguity test.
      const sshDuplicate = { id: sharedId, hostId: SSH_HOST } as unknown as ResolvedWorktree
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal row shape for host-scoped normalized alias test.
      const sshAlias = {
        id: `${REPO.id}::/repos/app/wt-0/`,
        hostId: SSH_HOST
      } as unknown as ResolvedWorktree
      worktrees.push(sshDuplicate, sshAlias)

      const snapshot = await cache.getSnapshot(
        async () => ({ worktrees, platformByRepoId: new Map() }),
        60_000,
        1
      )
      // Single publication pass reads each row's hostId once and id twice (byHostKey + byId).
      expect(rowReads).toBe(3 * count)
      rowReads = 0

      // 20 warm exact lookups visit only their single matched row's hostId (never N rows).
      for (let i = 0; i < 20; i += 1) {
        const match = cache.matchById(
          snapshot.worktrees,
          `${REPO.id}::/repos/app/wt-5`,
          LOCAL_EXECUTION_HOST_ID
        )
        expect(match).toHaveLength(1)
      }
      expect(rowReads).toBe(20)

      // Unscoped duplicate id returns both hosts (triggering selector_ambiguous); host-scoped picks one.
      expect(cache.matchById(snapshot.worktrees, sharedId)).toHaveLength(2)
      expect(cache.matchById(snapshot.worktrees, sharedId, SSH_HOST)).toEqual([sshDuplicate])

      // Exact match on local host must not hide a normalized alias on the required SSH host.
      expect(cache.matchById(snapshot.worktrees, `${REPO.id}::/repos/app/wt-0`, SSH_HOST)).toEqual([
        sshAlias
      ])

      // Unrelated array reference returns null so callers safely fall back.
      expect(cache.matchById([...snapshot.worktrees], sharedId)).toBeNull()
    }
  )

  it('preserves selector_ambiguous and offline SSH metadata fallback on warm catalogs', async () => {
    const localRepo = REPO
    const sshRepo: Repo = {
      ...REPO,
      executionHostId: SSH_HOST,
      connectionId: 'remote-box'
    }
    const sharedPath = '/repos/app/wt-shared'
    const sharedId = `${REPO.id}::${sharedPath}`
    const offlineSshId = `${REPO.id}::/repos/app/wt-offline`
    scanLocalRepoWorktreesForResolution.mockResolvedValue({
      ok: true,
      worktrees: [
        {
          path: sharedPath,
          head: '1234567890abcdef1234567890abcdef12345678',
          branch: 'refs/heads/main',
          isBare: false,
          isMainWorktree: true
        }
      ]
    })

    const runtime = new OrcaRuntimeService(
      partialRuntimeStore({
        getProjects: () => [],
        getRepos: () => [localRepo, sshRepo],
        getRepo: (id) => (id === REPO.id ? localRepo : undefined),
        setWorktreeMeta: (_id, patch) => makeWorktreeMeta(patch),
        getAllWorktreeMeta: () => ({
          [sharedId]: makeWorktreeMeta({ displayName: 'shared', hostId: SSH_HOST })
        }),
        getWorktreeMeta: () => undefined
      })
    )
    const mouseWheel = vi.fn().mockResolvedValue({ ok: true })
    runtime.setAgentBrowserBridge(makeBridge(mouseWheel))
    try {
      await runtime.readAgentWorkspaceSet('nonexistent-bot')

      // Same id published on local and SSH repos must remain ambiguous when unscoped.
      await expect(
        runtime.browserMouseWheel({ worktree: `id:${sharedId}`, dy: 10 })
      ).rejects.toThrow('selector_ambiguous')

      // Missing id still throws selector_not_found.
      await expect(
        runtime.browserMouseWheel({ worktree: `id:${REPO.id}::/repos/app/missing`, dy: 10 })
      ).rejects.toThrow('selector_not_found')

      // Offline SSH worktree absent from live catalog still resolves via SSH metadata fallback.
      const onlySshRuntime = new OrcaRuntimeService(
        partialRuntimeStore({
          getRepos: () => [sshRepo],
          getRepo: (id) => (id === REPO.id ? sshRepo : undefined),
          setWorktreeMeta: (_id, patch) => makeWorktreeMeta(patch),
          getAllWorktreeMeta: () => ({}),
          getWorktreeMeta: (id) =>
            id === offlineSshId
              ? makeWorktreeMeta({ displayName: 'offline-ssh', hostId: SSH_HOST })
              : undefined
        })
      )
      onlySshRuntime.setAgentBrowserBridge(makeBridge(mouseWheel))
      try {
        await onlySshRuntime.readAgentWorkspaceSet('nonexistent-bot')
        await onlySshRuntime.browserMouseWheel({ worktree: `id:${offlineSshId}`, dy: 10 })
        expect(mouseWheel).toHaveBeenLastCalledWith(
          10,
          undefined,
          offlineSshId,
          undefined,
          undefined,
          undefined
        )
      } finally {
        onlySshRuntime.setAgentBrowserBridge(null)
      }
    } finally {
      runtime.setAgentBrowserBridge(null)
    }
  })
})
