import { defineFixture } from '../../../component-fixtures/component-fixture'
import { THREADS } from '../../activity/sidebar/activity-inbox-v1-data-fixture'
import { SidebarSectionHeader } from '../SidebarSectionHeader'
import { ThreadDisplayMenu } from './ThreadDisplayMenu'
import { NewThreadButton, ThreadDestinationPicker } from './ThreadDestinationPicker'
import { DoneHeader, ThreadDoneButton, ThreadCard } from './ThreadCard'

const [first, ...rest] = THREADS.filter((thread) => thread.repo)
const home = {
  ...first,
  paneKey: 'home',
  repo: null,
  worktree: { ...first.worktree, displayName: 'Home' },
  paneTitle: 'New thread',
  latestEvent: null,
  currentAgentState: null,
  currentAgentEntry: null,
  paneEntry: undefined,
  responsePreview: '',
  unread: false,
  latestTimestamp: Date.now()
}

export const rows = defineFixture({
  width: 280,
  // Keyboard focus reveals the same action as hover.
  interact: (frame) =>
    frame.querySelectorAll<HTMLElement>('button[data-thread-target]')[1]?.focus(),
  render: () => (
    <div className="bg-worktree-sidebar pb-2">
      <SidebarSectionHeader
        title="Threads"
        sectionId="threads"
        actions={
          <>
            <ThreadDisplayMenu />
            <NewThreadButton busy={false} launch={() => {}} />
            <SamplePicker />
          </>
        }
      />
      <div className="worktree-sidebar-scrollbar overflow-y-auto pl-1">
        {[home, first, ...rest].slice(0, 8).map((thread, index) => (
          <ThreadCard
            key={thread.paneKey}
            thread={thread}
            home={thread === home}
            selected={index === 0}
            open={() => {}}
            action={<ThreadDoneButton done={false} label="Mark as done" onClick={() => {}} />}
          />
        ))}
        <DoneHeader expanded={false} count={128} onToggle={() => {}} />
      </div>
    </div>
  )
})

const repos = [...new Set(THREADS.flatMap((thread) => thread.repo ?? []))]
const worktrees = [...new Set([first, ...rest].map((thread) => thread.worktree))]

function SamplePicker() {
  return (
    <ThreadDestinationPicker
      store={{
        repos,
        repoMap: new Map(repos.map((repo) => [repo.id, repo])),
        worktreesByRepo: Object.fromEntries(
          repos.map((repo) => [repo.id, worktrees.filter((tree) => tree.repoId === repo.id)])
        ),
        folderWorkspaces: [],
        projectGroups: []
      }}
      busy={false}
      isBot={() => false}
      launch={() => {}}
    />
  )
}

export const destinations = defineFixture({
  width: 360,
  interact: (frame) => frame.querySelector('button')?.click(),
  render: () => (
    <div className="flex h-80 justify-end bg-worktree-sidebar p-2">
      <SamplePicker />
    </div>
  )
})
