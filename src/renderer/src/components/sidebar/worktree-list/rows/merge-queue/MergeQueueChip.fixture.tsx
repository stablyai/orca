import { defineFixture } from '@/component-fixtures/component-fixture'
import { useMergeQueueStore } from '@/store/merge-queue/merge-queue-store'
import type { Repo } from '#shared/repository/repo-types'
import type {
  HostedMergeQueueDeparture,
  HostedMergeQueueEntry,
  HostedMergeQueueJob,
  HostedMergeQueueSnapshot
} from '#shared/source-control/merge-queue/hosted-merge-queue-types'
import { MergeQueueChip } from './MergeQueueChip'

const repo: Repo = {
  id: 'fixture-repo',
  path: '/fixtures/acme-widgets',
  displayName: 'acme-widgets',
  badgeColor: '#6b7280',
  addedAt: 0,
  kind: 'git'
}

function entry(
  position: number,
  prNumber: number,
  title: string,
  mine: boolean,
  overrides: Partial<HostedMergeQueueEntry> = {}
): HostedMergeQueueEntry {
  return {
    prNumber,
    title,
    url: `https://example.invalid/pull/${prNumber}`,
    author: mine ? 'me' : 'teammate',
    position,
    state: 'waiting',
    etaSeconds: position * 300,
    enqueuedAt: '2026-12-17T10:00:00Z',
    mine,
    testCommitSha: `${prNumber}abcdef0`,
    checks: 'pending',
    ...overrides
  }
}

const removed: HostedMergeQueueDeparture = {
  prNumber: 412,
  title: 'feat(tasks): group cards by lane',
  url: 'https://example.invalid/pull/412',
  kind: 'removed',
  reason: 'Required status check "build-linux" failed',
  observedAt: 0
}

const queue = [
  entry(1, 430, 'fix(shell): quote paths with spaces', true, { state: 'running', etaSeconds: 240 }),
  entry(2, 428, 'docs: refresh the contributing guide', false, { state: 'running' }),
  entry(3, 441, 'perf(git): batch status reads', true),
  entry(4, 433, 'test: cover the settings migration', false)
]

function snapshot(
  entries: HostedMergeQueueEntry[],
  departures: HostedMergeQueueDeparture[] = []
): HostedMergeQueueSnapshot {
  return {
    branch: 'main',
    queueUrl: 'https://example.invalid/queue/main',
    totalCount: entries.length,
    entries,
    departures,
    readAt: 0,
    stale: false
  }
}

function seed(value: HostedMergeQueueSnapshot, open = false): void {
  // Why: the fixture page is reused, so each fixture installs its own api stub.
  stubMergeQueueApi(value)
  useMergeQueueStore.setState({
    byRepo: { [repo.id]: { status: 'ok', snapshot: value } },
    openRepoId: open ? repo.id : null
  })
}

function HeaderRow() {
  return (
    <div className="flex items-center gap-1.5 bg-worktree-sidebar p-2 text-[13px]">
      <span>acme-widgets</span>
      <MergeQueueChip repo={repo} />
    </div>
  )
}

export const mineQueued = defineFixture({
  width: 320,
  setup: () => seed(snapshot(queue)),
  render: () => <HeaderRow />
})

export const removedAlert = defineFixture({
  width: 320,
  setup: () =>
    seed(
      snapshot(
        [queue[1], queue[3]].map((e, i) => ({ ...e, position: i + 1 })),
        [removed]
      )
    ),
  render: () => <HeaderRow />
})

export const othersOnly = defineFixture({
  width: 320,
  setup: () => seed(snapshot([queue[1], queue[3]].map((e, i) => ({ ...e, position: i + 1 })))),
  render: () => <HeaderRow />
})

const jobs: HostedMergeQueueJob[] = [
  { name: 'build-linux', status: 'completed', conclusion: 'success', url: null },
  { name: 'test-unit', status: 'in_progress', conclusion: null, url: null }
]

/** Serves the seeded queue and sample jobs, so an expanded entry shows its jobs. */
function stubMergeQueueApi(value: HostedMergeQueueSnapshot): void {
  const mergeQueue: NonNullable<typeof window.api.mergeQueue> = {
    read: async () => ({ status: 'ok', snapshot: value }),
    jobs: async () => jobs,
    dismiss: async () => {}
  }
  Reflect.set(window.api, 'mergeQueue', mergeQueue)
}

export const popoverOpen = defineFixture({
  width: 480,
  setup: () => seed(snapshot(queue, [removed]), true),
  render: () => <HeaderRow />
})
