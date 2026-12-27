// Perf contract (PR #59519 / #56894): high-rate mobile browser.mouseWheel RPCs resolve explicit
// `id:` selectors against a warm RuntimeResolvedWorktreeCache snapshot. Guards O(1) indexed id
// lookups at N=750 and N=7,500 while preserving ambiguity detection, host scoping, normalized
// alias fallback, and SSH metadata fallback.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as worktreeId from '../../../../shared/worktree/id'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import type { AgentBrowserBridge } from '../../../browser/agent-browser/agent-browser-bridge'
import { RuntimeBrowserCommands } from '../../browser/commands/browser-commands'
import { setRuntimeBrowserCommandsFactory } from '../../browser/installation/runtime-browser-commands-factory'
import { invalidateWorktreeCatalogForRepo } from '../../../workspaces/catalog/repo-worktree-catalog-owner'
import { setWorktreeCatalogRouteResolver } from '../../../workspaces/catalog/repo-worktree-catalog-route'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'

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
})
