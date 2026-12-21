import { useAppStore } from '@/store'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { THREADS, now, MIN } from '../../activity/sidebar/activity-inbox-v1-data-fixture'
import { getWorktreeCardReviewCacheKeys } from '../workspace-card/review/worktree-card-review-resolution'
import { ThreadDoneButton, ThreadCard } from './ThreadCard'
import type { SidebarThread } from './thread-history'

// One card per state the Threads sidebar can show, for before/after comparisons.
const byId = (id: string) => THREADS.find((thread) => thread.paneKey === `inbox-${id}:leaf`)!
const relay = byId('relay')
const resize = byId('resize')
const lockfile = byId('lockfile')
const copy = byId('copy')
const triage = byId('triage-chat')

const working: SidebarThread = {
  ...relay,
  paneKey: 'states-working',
  paneTitle: 'Port the settings search',
  worktree: {
    ...relay.worktree,
    id: 'states-wt-search',
    branch: 'refs/heads/settings-search',
    displayName: 'settings-search',
    linkedPR: 412
  },
  currentAgentState: 'working',
  currentAgentEntry: { ...relay.currentAgentEntry!, state: 'working' },
  unread: false,
  latestTimestamp: now - 3 * MIN
}
const monitoring: SidebarThread = {
  ...working,
  paneKey: 'states-monitoring',
  paneTitle: 'Watch CI on the release branch',
  worktree: {
    ...relay.worktree,
    id: 'states-wt-ci',
    branch: 'refs/heads/release-ci',
    displayName: 'release-ci'
  },
  currentAgentState: 'monitoring',
  agentType: 'codex'
}
const remote: SidebarThread = {
  ...working,
  paneKey: 'states-remote',
  paneTitle: 'Profile the indexer on the build box',
  worktree: {
    ...working.worktree,
    id: 'states-wt-remote',
    path: '/srv/orca/indexer-profile',
    branch: 'refs/heads/indexer-profile',
    displayName: 'indexer-profile',
    hostId: 'ssh:build-box'
  }
}
const folder: SidebarThread = {
  ...copy,
  paneKey: 'states-folder',
  paneTitle: 'Summarize the meeting notes',
  worktree: { ...copy.worktree, id: 'states-wt-folder', branch: '', displayName: 'orca' }
}
const home: SidebarThread = {
  ...triage,
  paneKey: 'states-home',
  paneTitle: 'New thread',
  latestEvent: null,
  currentAgentState: null,
  currentAgentEntry: null,
  paneEntry: undefined,
  unread: false,
  latestTimestamp: now
}
const readDone: SidebarThread = {
  ...copy,
  paneKey: 'states-read',
  worktree: { ...copy.worktree, linkedPR: 398 },
  unread: false
}
const saved = {
  key: 'states-saved',
  host: 'local' as const,
  workspace: copy.worktree.id,
  agent: 'claude',
  title: 'Draft the changelog',
  at: now - 120 * MIN,
  chat: null,
  provider: null,
  pane: 'pane'
}
const closed: SidebarThread = {
  ...readDone,
  paneKey: 'states-closed',
  paneTitle: 'Draft the changelog',
  saved
}
const stopFailed: SidebarThread = {
  ...closed,
  paneKey: 'states-stop-failed',
  paneTitle: 'Rebuild the search index',
  saved: { ...saved, pendingClose: { kind: 'terminal', pane: 'pane', handle: 'h', ptyId: 'p' } }
}

type State = { label: string; thread: SidebarThread; home?: boolean; done?: boolean }
const LIVE: State[] = [
  { label: 'Working, open PR', thread: working },
  { label: 'Monitoring', thread: monitoring },
  { label: 'Needs you', thread: relay },
  { label: 'Failed', thread: lockfile },
  { label: 'Finished, unread', thread: resize },
  { label: 'Remote SSH host', thread: remote }
]
const SETTLED: State[] = [
  { label: 'Finished, read, merged PR', thread: readDone },
  { label: 'Folder named like its project', thread: folder },
  { label: 'Home, not started', thread: home, home: true },
  { label: 'No project (bot)', thread: triage },
  { label: 'Closed', thread: closed },
  { label: 'Stop unconfirmed', thread: stopFailed },
  { label: 'In Done list', thread: { ...readDone, paneKey: 'states-done' }, done: true }
]

const repo = working.repo!

function setup(display?: Record<string, boolean>) {
  return () => {
    const review = (thread: SidebarThread, number: number, state: 'open' | 'merged') => {
      const key = getWorktreeCardReviewCacheKeys(
        thread.worktree,
        repo,
        undefined
      ).hostedReviewCacheKey
      const data = {
        provider: 'github' as const,
        number,
        title: thread.paneTitle,
        url: `https://github.com/example/orca/pull/${number}`,
        state,
        status: 'success' as const,
        updatedAt: new Date(now).toISOString(),
        mergeable: 'MERGEABLE' as const
      }
      return [key, { fetchedAt: now, data }] as const
    }
    useAppStore.setState((state) => ({
      settings: state.settings
        ? {
            ...state.settings,
            ...(display
              ? { threadRowDisplay: { ...state.settings.threadRowDisplay, ...display } }
              : {})
          }
        : null,
      hostedReviewCache: Object.fromEntries([
        review(working, 412, 'open'),
        review(readDone, 398, 'merged')
      ]),
      sshTargetLabels: new Map([['build-box', 'build-box']])
    }))
  }
}

function cards(states: State[]) {
  return () => (
    <div className="flex flex-col bg-worktree-sidebar px-1 py-2">
      {states.map(({ label, thread, home: isHome, done }) => (
        <div key={thread.paneKey}>
          <div className="px-2.5 pt-1.5 text-2xs font-medium uppercase tracking-wide text-muted-foreground/60">
            {label}
          </div>
          <ThreadCard
            thread={thread}
            home={isHome}
            done={done}
            localName="MacBook Pro"
            selected={false}
            open={() => {}}
            action={
              <ThreadDoneButton
                done={Boolean(done)}
                label={done ? 'Reopen thread' : 'Mark as done'}
                onClick={() => {}}
              />
            }
          />
        </div>
      ))}
    </div>
  )
}

const ALL_FIELDS = {
  projectBadge: true,
  workspaceName: true,
  projectName: true,
  agentIcon: true,
  timestamp: true,
  status: true
}

// Defaults use each branch's own display options; allFields turns every option on.
export const live = defineFixture({ width: 280, setup: setup(), render: cards(LIVE) })
export const settled = defineFixture({ width: 280, setup: setup(), render: cards(SETTLED) })
export const liveAllFields = defineFixture({
  width: 280,
  setup: setup(ALL_FIELDS),
  render: cards(LIVE)
})
export const settledAllFields = defineFixture({
  width: 280,
  setup: setup(ALL_FIELDS),
  render: cards(SETTLED)
})
/** Hover reveals Mark as done; keyboard focus does the same. */
export const focused = defineFixture({
  width: 280,
  setup: setup(),
  interact: (frame) =>
    frame.querySelectorAll<HTMLElement>('button[data-thread-target]')[0]?.focus(),
  render: () => (
    <div className="bg-worktree-sidebar px-1 py-2">
      {[working, relay, resize].map((thread, index) => (
        <ThreadCard
          key={thread.paneKey}
          thread={thread}
          localName="MacBook Pro"
          selected={index === 2}
          open={() => {}}
          action={<ThreadDoneButton done={false} label="Mark as done" onClick={() => {}} />}
        />
      ))}
    </div>
  )
})
