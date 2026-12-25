import { act } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import type * as HostQueryPersistence from '../../query/host-query-persistence'
import type { RepoSummary } from '../mobile-tasks-provider-detail-types'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import { taskListKey } from '../screen-state/task-query-storage'
import { GITHUB_REPO } from './task-stream-project-edit-sync.test-fixture'
import {
  projectRow,
  withProjectEditSyncHarness as withHarness
} from './task-stream-project-edit-sync.test-harness'

vi.mock('react-native', () => ({}))
vi.mock('../../platform/haptics/haptics', () => ({
  triggerError: () => {},
  triggerSuccess: () => {}
}))
vi.mock('../../query/host-query-persistence', async (importOriginal) => {
  const original = await importOriginal<typeof HostQueryPersistence>()
  return {
    ...original,
    restoreStoredHostQueries: async () => {}
  }
})

describe('GitHub Projects board edit stream sync (STA-32887)', () => {
  it('restarts For you GitHub read instead of staying on Loading tasks when a board close succeeds mid-read', () =>
    withHarness(
      { initialView: 'board', visibleProviders: ['github'], deferProjectUpdate: true },
      async (harness) => {
        const row = projectRow('item-42', 42, 'ISSUE')
        let editPromise!: Promise<void>
        act(() => {
          editPromise = harness.model().mutateProjectRowIssueOrPr(row, { state: 'closed' })
        })
        await harness.tick()

        // Switch to For you (no saved rows, GitHub only) while the board close RPC is still saving.
        harness.setHoldGitHubBatch(true)
        harness.setViewOnly('for-you')
        await harness.tick()
        expect(harness.model().streamsSettled).toBe(false)
        expect(harness.model().streamsReading).toBe(true)
        expect(
          harness.sent.filter((call) => call.method === 'github.listWorkItemsBatch')
        ).toHaveLength(1)

        // Board edit succeeds while the first For you GitHub batch read is in flight.
        harness.setHoldGitHubBatch(false)
        await harness.resolveDeferredProjectUpdate()
        await act(async () => {
          await editPromise
        })
        await harness.releaseGitHubBatch()
        await harness.flush()

        expect(harness.model().streamsSettled).toBe(true)
        expect(harness.model().streamsReading).toBe(false)
        expect(harness.model().streamNotice).toBe('')
        expect(
          harness.sent.filter((call) => call.method === 'github.listWorkItemsBatch').length
        ).toBeGreaterThanOrEqual(2)
        expect(harness.forYouTitles()).not.toContain('Board issue #42')
        expect(harness.forYouTitles()).toContain('Board PR #7')
      }
    ))

  it('re-reads only GitHub streams on For you with saved rows and keeps unaffected Linear at 0 RPCs', () =>
    withHarness(
      { initialView: 'for-you', visibleProviders: ['github', 'linear'], deferProjectUpdate: true },
      async (harness) => {
        expect(harness.forYouTitles()).toEqual(['Board PR #7', 'Board issue #42', 'Linear task'])

        await harness.switchView('board')
        let editPromise!: Promise<void>
        act(() => {
          editPromise = harness
            .model()
            .mutateProjectRowIssueOrPr(projectRow('item-42', 42, 'ISSUE'), { state: 'closed' })
        })
        await harness.tick()

        // Switch back to For you while saving; cached rows are still fresh (< 60s), so no read starts on switch.
        harness.sent.length = 0
        await harness.switchView('for-you')
        expect(harness.sent).toEqual([])
        expect(harness.forYouTitles()).toContain('Board issue #42')

        // Board edit succeeds: GitHub stream refreshes, Linear stays at 0 RPCs, closed item disappears.
        await harness.resolveDeferredProjectUpdate()
        await act(async () => {
          await editPromise
        })
        await harness.flush()

        expect(harness.sent.some((call) => call.method === 'github.listWorkItemsBatch')).toBe(true)
        expect(harness.sent.some((call) => call.method === 'linear.listIssues')).toBe(false)
        expect(harness.forYouTitles()).not.toContain('Board issue #42')
        expect(harness.forYouTitles()).toContain('Linear task')
      }
    ))

  it('fires 0 stream/list RPCs while staying on Projects board, then re-reads only GitHub on switch', () =>
    withHarness(
      { initialView: 'for-you', visibleProviders: ['github', 'linear'] },
      async (harness) => {
        await harness.switchView('board')
        harness.sent.length = 0
        harness.loadingTransitions.length = 0

        await act(async () => {
          await harness
            .model()
            .mutateProjectRowIssueOrPr(projectRow('item-42', 42, 'ISSUE'), { state: 'closed' })
        })
        await act(async () => {
          await harness
            .model()
            .mutateProjectRowMetadata(projectRow('item-42', 42, 'ISSUE'), { addLabels: ['bug'] })
        })
        await act(async () => {
          await harness
            .model()
            .mergeProjectGitHubPullRequest(projectRow('item-7', 7, 'PULL_REQUEST'), 'squash')
        })
        await harness.tick()

        expect(harness.sent.map((call) => call.method)).toEqual([
          'github.project.updateIssueBySlug',
          'github.project.updateIssueBySlug',
          'github.mergePR'
        ])
        expect(harness.loadingTransitions).not.toContain(true)

        // Switching back to For you within 60s re-reads GitHub fresh and skips Linear (0 RPCs).
        harness.sent.length = 0
        await harness.switchView('for-you')
        expect(harness.sent.some((call) => call.method === 'github.listWorkItemsBatch')).toBe(true)
        expect(harness.sent.some((call) => call.method === 'linear.listIssues')).toBe(false)
        expect(harness.forYouTitles()).toEqual(['Linear task'])
      }
    ))

  it('refreshes Issues when switching from Projects board to Issues before the board edit settles', () =>
    withHarness(
      { initialView: 'board', visibleProviders: ['github', 'linear'], deferProjectUpdate: true },
      async (harness) => {
        let editPromise!: Promise<void>
        act(() => {
          editPromise = harness
            .model()
            .mutateProjectRowIssueOrPr(projectRow('item-42', 42, 'ISSUE'), { state: 'closed' })
        })
        await harness.tick()

        await harness.switchView('issues')
        expect(harness.model().items.map((item) => item.title)).toContain('Board issue #42')
        harness.sent.length = 0

        await harness.resolveDeferredProjectUpdate()
        await act(async () => {
          await editPromise
        })
        await harness.flush()

        expect(harness.sent.some((call) => call.method === 'github.listWorkItems')).toBe(true)
        expect(harness.sent.some((call) => call.method === 'linear.listIssues')).toBe(false)
        expect(harness.model().items.map((item) => item.title)).not.toContain('Board issue #42')
      }
    ))

  it('does not cancel or re-trigger reads on a reconnected client when a pre-reconnect board edit settles', () =>
    withHarness(
      { initialView: 'board', visibleProviders: ['github'], deferProjectUpdate: true },
      async (harness) => {
        let editPromise!: Promise<void>
        act(() => {
          editPromise = harness
            .model()
            .mutateProjectRowIssueOrPr(projectRow('item-42', 42, 'ISSUE'), { state: 'closed' })
        })
        await harness.tick()

        // Simulate reconnect before switching to For you, with a new batch read in flight on the new connection.
        harness.bumpConnectionGeneration()
        harness.addOpenGitHubIssue(100, 'Post-reconnect issue')
        harness.setHoldGitHubBatch(true)
        harness.setViewOnly('for-you')
        await harness.tick()
        expect(
          harness.sent.filter((call) => call.method === 'github.listWorkItemsBatch')
        ).toHaveLength(1)

        await harness.resolveDeferredProjectUpdate()
        await act(async () => {
          await editPromise
        })
        await harness.releaseGitHubBatch()
        await harness.flush()

        expect(
          harness.sent.filter((call) => call.method === 'github.listWorkItemsBatch')
        ).toHaveLength(1)
        expect(harness.model().streamsSettled).toBe(true)
        expect(harness.forYouTitles()).toContain('Post-reconnect issue')
      }
    ))

  it('recovers cleanly on direct invalidateTaskStreams and fires 0 stream RPCs after unmount', () =>
    withHarness({ initialView: 'board', visibleProviders: ['github'] }, async (harness) => {
      harness.setHoldGitHubBatch(true)
      harness.setViewOnly('for-you')
      await harness.tick()
      expect(harness.model().streamsSettled).toBe(false)

      harness.setHoldGitHubBatch(false)
      act(() => {
        harness.model().invalidateTaskStreams({ provider: 'github' })
      })
      await harness.releaseGitHubBatch()
      await harness.flush()

      expect(harness.model().streamsSettled).toBe(true)
      expect(harness.model().streamsReading).toBe(false)
      expect(harness.forYouTitles()).toContain('Board issue #42')

      // After unmount, late invalidation or refresh must not fire new stream RPCs.
      const capturedInvalidate = harness.model().invalidateTaskStreams
      const capturedRefresh = harness.model().refreshTaskStreams
      harness.setHoldGitHubBatch(true)
      act(() => {
        void capturedRefresh({})
      })
      await harness.tick()
      const batchesBeforeUnmount = harness.sent.filter(
        (call) => call.method === 'github.listWorkItemsBatch'
      ).length
      harness.unmount()
      harness.setHoldGitHubBatch(false)
      act(() => {
        capturedInvalidate({ provider: 'github' })
        void capturedRefresh({ join: true })
      })
      await harness.releaseGitHubBatch()
      await harness.tick()
      expect(
        harness.sent.filter((call) => call.method === 'github.listWorkItemsBatch')
      ).toHaveLength(batchesBeforeUnmount)
    }))

  it('refreshes Linear stream and switched Linear board when createLinearSubIssue succeeds mid-read', () =>
    withHarness(
      { initialView: 'board', visibleProviders: ['github', 'linear'], deferLinearCreate: true },
      async (harness) => {
        act(() => {
          harness.model().setLinearSubIssueTitle('New sub-issue')
        })
        let createPromise!: Promise<void>
        act(() => {
          createPromise = harness.model().createLinearSubIssue(harness.linearTask)
        })
        await harness.tick()

        harness.setHoldLinearList(true)
        harness.setViewOnly('for-you')
        await harness.tick()
        expect(harness.model().streamsSettled).toBe(false)
        const githubBatchesBefore = harness.sent.filter(
          (call) => call.method === 'github.listWorkItemsBatch'
        ).length

        harness.setHoldLinearList(false)
        await harness.resolveDeferredLinearCreate()
        await act(async () => {
          await createPromise
        })
        await harness.releaseLinearList()
        await harness.flush()

        expect(harness.model().streamsSettled).toBe(true)
        expect(harness.model().streamsReading).toBe(false)
        expect(
          harness.sent.filter((call) => call.method === 'github.listWorkItemsBatch').length
        ).toBe(githubBatchesBefore)
        expect(harness.forYouTitles()).toContain('New sub-issue')

        // Switching from For you onto the Linear board mid-create reloads the Linear board with 0 GitHub RPCs.
        act(() => {
          harness.model().setLinearSubIssueTitle('Board sub-issue')
        })
        act(() => {
          createPromise = harness.model().createLinearSubIssue(harness.linearTask)
        })
        await harness.tick()
        await harness.switchView('board', 'open', 'linear')
        harness.sent.length = 0
        await harness.resolveDeferredLinearCreate()
        await act(async () => {
          await createPromise
        })
        await harness.flush()
        expect(harness.sent.some((call) => call.method === 'linear.listIssues')).toBe(true)
        expect(harness.sent.some((call) => call.method.startsWith('github.'))).toBe(false)
        expect(harness.model().items.map((item) => item.title)).toContain('Board sub-issue')
      }
    ))

  it('keeps a queued stacked PR visible in saved open lists and board state when merged from Projects board (STA-33008)', () =>
    withHarness(
      {
        initialView: 'for-you',
        visibleProviders: ['github'],
        mergeResponse: { ok: true, queued: true }
      },
      async (harness) => {
        expect(harness.forYouTitles()).toContain('Board PR #7')
        await harness.switchView('prs', 'open')
        expect(harness.model().items.map((item) => item.title)).toContain('Board PR #7')

        await harness.switchView('board')
        const prRow = projectRow('item-7', 7, 'PULL_REQUEST')
        act(() => {
          harness.model().setProjectRowItem(prRow)
        })
        await act(async () => {
          await harness.model().mergeProjectGitHubPullRequest(prRow, 'squash')
        })
        await harness.tick()

        // Queued stacked PR is still open on GitHub: keep board row OPEN and keep it in saved open lists.
        expect(harness.model().projectRowItem?.content.state).toBe('OPEN')
        const savedOpenPrs = harness.queryClient.getQueryData<{ items: TaskItem[] }>(
          taskListKey('host-1', {
            provider: 'github',
            kind: 'prs',
            query: 'is:pr is:open',
            repos: GITHUB_REPO.id
          })
        )?.items
        expect(savedOpenPrs?.map((item) => item.title)).toContain('Board PR #7')

        // Hold For you refresh so we inspect the saved open cache before a new read completes.
        harness.setHoldGitHubBatch(true)
        harness.setViewOnly('for-you')
        await harness.tick()
        expect(harness.forYouTitles()).toContain('Board PR #7')
        await harness.releaseGitHubBatch()
        await harness.flush()
      }
    ))

  it('skips reloading an unrelated paged list when a board edit settles after its server disconnected (STA-33007)', () => {
    const localRepo: RepoSummary = {
      id: 'repo-local',
      displayName: 'local-app',
      path: '/work/local-app',
      kind: 'git',
      upstream: { owner: 'acme', repo: 'local-app' }
    }
    return withHarness(
      {
        initialView: 'board',
        visibleProviders: ['github'],
        deferProjectUpdate: true,
        repos: [localRepo],
        githubRecords: [
          {
            id: 'issue:101',
            type: 'issue',
            number: 101,
            title: 'Local page 1 issue',
            state: 'open',
            url: 'https://github.com/acme/local-app/issues/101',
            labels: [],
            updatedAt: '2026-12-20T02:00:00Z',
            author: 'alice',
            assignedToMe: true
          }
        ],
        // Server hosting acme/server2-app disconnected while drawer was open.
        findProjectRowRepo: () => null
      },
      async (harness) => {
        const disconnectedRow = projectRow('item-42', 42, 'ISSUE', 'acme/server2-app')
        let editPromise!: Promise<void>
        act(() => {
          editPromise = harness
            .model()
            .mutateProjectRowIssueOrPr(disconnectedRow, { state: 'closed' })
        })
        await harness.tick()

        // Switch to unrelated local-app Issues and page down to page 2 before save finishes.
        await harness.switchView('issues', 'open')
        const page1 = harness.model().items.filter((item) => item.provider === 'github')
        const page2Item: Extract<TaskItem, { provider: 'github' }> = {
          key: 'github:repo-local:issue:102',
          provider: 'github',
          title: 'Local page 2 issue',
          subtitle: 'local-app #102',
          status: 'Open',
          updatedAt: '2026-12-20T01:00:00Z',
          source: {
            id: 'issue:102',
            type: 'issue',
            number: 102,
            title: 'Local page 2 issue',
            state: 'open',
            url: 'https://github.com/acme/local-app/issues/102',
            labels: [],
            updatedAt: '2026-12-20T01:00:00Z',
            author: 'alice',
            repoId: localRepo.id,
            repoName: localRepo.displayName
          }
        }
        act(() => {
          harness.model().setGithubPages([page1, [page2Item]])
          harness.model().setItems([...page1, page2Item])
        })
        expect(harness.model().githubPages).toHaveLength(2)

        harness.sent.length = 0
        await harness.resolveDeferredProjectUpdate()
        await act(async () => {
          await editPromise
        })
        await harness.flush()

        expect(harness.sent.some((call) => call.method === 'github.listWorkItems')).toBe(false)
        expect(harness.sent.some((call) => call.method === 'github.countWorkItems')).toBe(false)
        expect(harness.model().githubPages).toHaveLength(2)
        expect(harness.model().items.map((item) => item.title)).toContain('Local page 2 issue')

        // Non-state metadata edits on the disconnected server row also skip reloading unrelated local-app.
        await harness.switchView('board')
        let metaPromise!: Promise<void>
        act(() => {
          metaPromise = harness
            .model()
            .mutateProjectRowMetadata(disconnectedRow, { addLabels: ['triage'] })
        })
        await harness.tick()
        await harness.switchView('issues', 'open')
        act(() => {
          harness.model().setGithubPages([page1, [page2Item]])
          harness.model().setItems([...page1, page2Item])
        })
        harness.sent.length = 0
        await harness.resolveDeferredProjectUpdate()
        await act(async () => {
          await metaPromise
        })
        await harness.flush()
        expect(harness.sent.some((call) => call.method === 'github.listWorkItems')).toBe(false)
        expect(harness.model().githubPages).toHaveLength(2)
      }
    )
  })

  it('keeps fork issue #42 visible and preserves fork pages when closing parent issue #42 on Projects board (STA-33006)', () => {
    const forkRepo: RepoSummary = {
      id: 'repo-fork',
      displayName: 'core',
      path: '/work/core',
      kind: 'git',
      issueSourcePreference: 'origin',
      upstream: { owner: 'acme', repo: 'core' }
    }
    return withHarness(
      {
        initialView: 'for-you',
        visibleProviders: ['github'],
        deferProjectUpdate: true,
        repos: [forkRepo],
        githubRecords: [
          {
            id: 'issue:42',
            type: 'issue',
            number: 42,
            title: 'Fork own issue #42',
            state: 'open',
            url: 'https://github.com/alice/core/issues/42',
            labels: [],
            updatedAt: '2026-12-20T02:00:00Z',
            author: 'alice',
            assignedToMe: true
          }
        ],
        sourcesByRepoId: {
          [forkRepo.id]: {
            issues: { owner: 'alice', repo: 'core' },
            prs: { owner: 'acme', repo: 'core' },
            upstreamCandidate: { owner: 'acme', repo: 'core' }
          }
        },
        // Mirrors real upstream fallback in findRepoForGitHubProjectRepository when only fork is in Orca.
        findProjectRowRepo: () => forkRepo
      },
      async (harness) => {
        expect(harness.forYouTitles()).toContain('Fork own issue #42')
        await harness.switchView('issues', 'open')
        expect(harness.model().items.map((item) => item.title)).toContain('Fork own issue #42')

        await harness.switchView('board')
        const parentRow = projectRow('item-parent-42', 42, 'ISSUE', 'acme/core')
        let editPromise!: Promise<void>
        act(() => {
          editPromise = harness.model().mutateProjectRowIssueOrPr(parentRow, { state: 'closed' })
        })
        await harness.tick()

        // Switch to fork's Issues list and page down before parent #42 save finishes.
        await harness.switchView('issues', 'open')
        const page1 = harness.model().items.filter((item) => item.provider === 'github')
        const page2Item: Extract<TaskItem, { provider: 'github' }> = {
          key: 'github:repo-fork:issue:99',
          provider: 'github',
          title: 'Fork page 2 issue',
          subtitle: 'core #99',
          status: 'Open',
          updatedAt: '2026-12-20T01:00:00Z',
          source: {
            id: 'issue:99',
            type: 'issue',
            number: 99,
            title: 'Fork page 2 issue',
            state: 'open',
            url: 'https://github.com/alice/core/issues/99',
            labels: [],
            updatedAt: '2026-12-20T01:00:00Z',
            author: 'alice',
            repoId: forkRepo.id,
            repoName: forkRepo.displayName
          }
        }
        act(() => {
          harness.model().setGithubPages([page1, [page2Item]])
          harness.model().setItems([...page1, page2Item])
        })

        harness.sent.length = 0
        await harness.resolveDeferredProjectUpdate()
        await act(async () => {
          await editPromise
        })
        await harness.flush()

        // 0 RPCs on fork's Issues list, page 2 preserved, and fork's own #42 stays visible everywhere.
        expect(harness.sent.some((call) => call.method === 'github.listWorkItems')).toBe(false)
        expect(harness.model().githubPages).toHaveLength(2)
        expect(harness.model().items.map((item) => item.title)).toContain('Fork own issue #42')
        expect(harness.model().items.map((item) => item.title)).toContain('Fork page 2 issue')
        const savedOpenIssues = harness.queryClient.getQueryData<{ items: TaskItem[] }>(
          taskListKey('host-1', {
            provider: 'github',
            kind: 'issues',
            query: 'is:issue is:open',
            repos: forkRepo.id
          })
        )?.items
        expect(savedOpenIssues?.map((item) => item.title)).toContain('Fork own issue #42')

        // Hold For you refresh to verify saved For you cache did not lose fork's own #42.
        harness.setHoldGitHubBatch(true)
        harness.setViewOnly('for-you')
        await harness.tick()
        expect(harness.forYouTitles()).toContain('Fork own issue #42')
        await harness.releaseGitHubBatch()
        await harness.flush()
      }
    )
  })

  it('still removes and reloads parent issue #42 when the fork reads upstream issues (STA-32937 + STA-33006)', () => {
    const forkRepo: RepoSummary = {
      id: 'repo-fork',
      displayName: 'core',
      path: '/work/core',
      kind: 'git',
      issueSourcePreference: 'upstream',
      upstream: { owner: 'acme', repo: 'core' }
    }
    return withHarness(
      {
        initialView: 'for-you',
        visibleProviders: ['github'],
        deferProjectUpdate: true,
        repos: [forkRepo],
        githubRecords: [
          {
            id: 'issue:42',
            type: 'issue',
            number: 42,
            title: 'Parent upstream issue #42',
            state: 'open',
            url: 'https://github.com/acme/core/issues/42',
            labels: [],
            updatedAt: '2026-12-20T02:00:00Z',
            author: 'alice',
            assignedToMe: true
          }
        ],
        sourcesByRepoId: {
          [forkRepo.id]: {
            issues: { owner: 'acme', repo: 'core' },
            prs: { owner: 'acme', repo: 'core' },
            upstreamCandidate: { owner: 'acme', repo: 'core' }
          }
        },
        findProjectRowRepo: () => forkRepo
      },
      async (harness) => {
        expect(harness.forYouTitles()).toContain('Parent upstream issue #42')
        await harness.switchView('issues', 'open')
        expect(harness.model().items.map((item) => item.title)).toContain(
          'Parent upstream issue #42'
        )

        await harness.switchView('board')
        const parentRow = projectRow('item-parent-42', 42, 'ISSUE', 'acme/core')
        let editPromise!: Promise<void>
        act(() => {
          editPromise = harness.model().mutateProjectRowIssueOrPr(parentRow, { state: 'closed' })
        })
        await harness.tick()

        await harness.switchView('issues', 'open')
        harness.sent.length = 0
        await harness.resolveDeferredProjectUpdate()
        await act(async () => {
          await editPromise
        })
        await harness.flush()

        expect(harness.sent.some((call) => call.method === 'github.listWorkItems')).toBe(true)
        expect(harness.model().items.map((item) => item.title)).not.toContain(
          'Parent upstream issue #42'
        )
      }
    )
  })
})
