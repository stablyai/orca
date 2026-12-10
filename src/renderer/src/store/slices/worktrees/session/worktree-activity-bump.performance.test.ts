// @vitest-environment happy-dom
/**
 * Perf contract guarding PR #62596: activity bumps on terminal binds (active, inactive, remote, and
 * unlisted detected checkouts) must not publish new `detectedWorktreesByRepo` or `worktreesByRepo`
 * references or invalidate `AgentStatusProjection` owner inputs, which previously forced a full
 * 3,925-workspace sidebar re-render on every split.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { DetectedWorktree, Worktree } from '../../../../../../shared/worktree/types'
import { sameStructuredAgentSessionOwnerInputs } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { createTestStore } from '../../../testing/app-store-test-fixture'
import { makeWorktree } from '../worktree.test-fixture'

function makeRepo(id: string, executionHostId: Repo['executionHostId'] = 'local'): Repo {
  return {
    id,
    path: `/${id}`,
    displayName: id,
    badgeColor: '#000000',
    addedAt: 1_000,
    executionHostId
  }
}

function asDetected(worktree: Worktree, visible = true): DetectedWorktree {
  return {
    ...worktree,
    ownership: 'orca-managed',
    selectedCheckout: false,
    visible
  }
}

function stubUpdateMeta() {
  const updateMeta = vi.fn().mockResolvedValue(null)
  const previousApi: unknown = Reflect.get(window, 'api')
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      ...(typeof previousApi === 'object' && previousApi !== null ? previousApi : {}),
      worktrees: { updateMeta }
    }
  })
  return () => {
    if (previousApi === undefined) {
      Reflect.deleteProperty(window, 'api')
    } else {
      Object.defineProperty(window, 'api', { configurable: true, value: previousApi })
    }
  }
}

describe('bumpWorktreeActivity perf contract (PR #62596)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('publishes zero catalog or projection-owner invalidations across active binds and inactive/remote/unlisted bumps', () => {
    vi.useFakeTimers()
    vi.setSystemTime(50_000)
    const restore = stubUpdateMeta()
    try {
      const activeLocal = makeWorktree({
        id: 'repo-1::/active',
        repoId: 'repo-1',
        hostId: 'local',
        lastActivityAt: 1_000
      })
      const inactiveLocal = makeWorktree({
        id: 'repo-1::/inactive',
        repoId: 'repo-1',
        hostId: 'local',
        lastActivityAt: 2_000
      })
      const remoteRow = makeWorktree({
        id: 'repo-2::/remote',
        repoId: 'repo-2',
        hostId: 'ssh:box',
        lastActivityAt: 3_000
      })
      const unlistedDetected = makeWorktree({
        id: 'repo-1::/unlisted',
        repoId: 'repo-1',
        hostId: 'local',
        lastActivityAt: 500
      })

      const store = createTestStore()
      store.setState({
        activeWorktreeId: activeLocal.id,
        repos: [makeRepo('repo-1', 'local'), makeRepo('repo-2', 'ssh:box')],
        worktreesByRepo: {
          'repo-1': [activeLocal, inactiveLocal],
          'repo-2': [remoteRow]
        },
        detectedWorktreesByRepo: {
          'repo-1': {
            repoId: 'repo-1',
            authoritative: true,
            source: 'git',
            worktrees: [
              asDetected(activeLocal, true),
              asDetected(inactiveLocal, true),
              asDetected(unlistedDetected, false)
            ]
          },
          'repo-2': {
            repoId: 'repo-2',
            authoritative: true,
            source: 'git',
            worktrees: [asDetected(remoteRow, true)]
          }
        },
        tabsByWorktree: {
          [activeLocal.id]: [
            {
              id: 'tab-1',
              worktreeId: activeLocal.id,
              title: 'zsh',
              customTitle: null,
              color: null,
              sortOrder: 0,
              ptyId: 'pty-1',
              createdAt: 1_000
            }
          ]
        },
        ptyIdsByTabId: { 'tab-1': ['pty-1'] }
      })

      let worktreesByRepoPubs = 0
      let detectedWorktreesByRepoPubs = 0
      let ownerInputInvalidations = 0
      const unsubscribe = store.subscribe((next, prev) => {
        if (next.worktreesByRepo !== prev.worktreesByRepo) {
          worktreesByRepoPubs += 1
        }
        if (next.detectedWorktreesByRepo !== prev.detectedWorktreesByRepo) {
          detectedWorktreesByRepoPubs += 1
        }
        if (!sameStructuredAgentSessionOwnerInputs(next, prev)) {
          ownerInputInvalidations += 1
        }
      })

      try {
        const before = store.getState()
        // Split PTY bind on the active worktree triggers bumpWorktreeActivity.
        before.updateTabPtyId('tab-1', 'pty-2')
        vi.setSystemTime(51_000)
        store.getState().bumpWorktreeActivity(inactiveLocal.id)
        vi.setSystemTime(52_000)
        store.getState().bumpWorktreeActivity(remoteRow.id)
        vi.setSystemTime(53_000)
        store.getState().bumpWorktreeActivity(unlistedDetected.id)

        const after = store.getState()
        expect(worktreesByRepoPubs).toBe(0)
        expect(detectedWorktreesByRepoPubs).toBe(0)
        expect(ownerInputInvalidations).toBe(0)
        expect(after.worktreesByRepo).toBe(before.worktreesByRepo)
        expect(after.detectedWorktreesByRepo).toBe(before.detectedWorktreesByRepo)
      } finally {
        unsubscribe()
      }
    } finally {
      restore()
    }
  })
})
