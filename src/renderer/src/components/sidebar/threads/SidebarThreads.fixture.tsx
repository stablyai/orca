import { ThreadMenu } from './ThreadMenu'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { THREADS } from '../../activity/sidebar/activity-inbox-v1-data-fixture'
import { SidebarSectionHeader } from '../SidebarSectionHeader'
import { ThreadDisplayMenu } from './ThreadDisplayMenu'
import { NewThreadButton, ThreadDestinationPicker } from './ThreadDestinationPicker'
import { ThreadList } from './ThreadList'
import type { ThreadRow } from './thread-tree'
import { ThreadDoneButton, ThreadCard } from './ThreadCard'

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

const completed = Array.from({ length: 128 }, (_, index) => ({
  ...rest[index % rest.length],
  paneTitle: [
    'Review the release notes',
    'Update onboarding copy',
    'Check the mobile layout',
    'Verify the lockfile'
  ][index % 4],
  paneKey: `done-${index}`,
  unread: false
}))

function sampleRow({ thread, ...branch }: ThreadRow) {
  const done = thread.paneKey.startsWith('done-')
  return (
    <ThreadCard
      key={thread.paneKey}
      thread={thread}
      home={thread === home}
      selected={thread === home}
      open={() => {}}
      {...branch}
      action={
        <ThreadDoneButton
          done={done}
          label={done ? 'Reopen thread' : 'Move to Done'}
          title={thread.paneTitle}
          onClick={() => {}}
        />
      }
    />
  )
}

export const rows = defineFixture({
  width: 280,
  // Keyboard focus reveals the same action as hover.
  interact: (frame) =>
    frame.querySelectorAll<HTMLElement>('button[data-thread-target]')[1]?.focus(),
  render: () => (
    <div className="flex h-90 flex-col bg-worktree-sidebar pb-2">
      <SidebarSectionHeader
        title="Threads"
        sectionId="threads"
        actions={
          <>
            <NewThreadButton busy={false} launch={() => {}} />
            <SamplePicker />
            <ThreadDisplayMenu />
          </>
        }
      />
      <ThreadList threads={[home, first, ...rest]} doneThreads={completed} renderRow={sampleRow} />
    </div>
  )
})

const longList = completed.map((_, i) => ({ ...rest[i % rest.length], paneKey: `active-${i}` }))
function limitedHeight(count: number) {
  return defineFixture({
    width: 280,
    render: () => (
      <div className="flex h-60 flex-col bg-worktree-sidebar pb-2">
        <SidebarSectionHeader title="Threads" sectionId="threads" actions={null} />
        <ThreadList
          threads={longList}
          doneThreads={completed.slice(0, count)}
          renderRow={sampleRow}
        />
      </div>
    )
  })
}
export const long = limitedHeight(128)
export const emptyDone = limitedHeight(0)

function singleThread(doneCount: number, expand = false) {
  return defineFixture({
    width: 280,
    interact: expand
      ? (frame) => frame.querySelector<HTMLElement>('button[aria-expanded]')?.click()
      : undefined,
    render: () => (
      <div className="flex h-60 flex-col bg-worktree-sidebar pb-2">
        <SidebarSectionHeader title="Threads" sectionId="threads" actions={null} />
        <ThreadList
          threads={[home]}
          doneThreads={completed.slice(0, doneCount)}
          renderRow={sampleRow}
        />
      </div>
    )
  })
}
export const single = singleThread(0)
export const expandedDone = singleThread(12, true)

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

export const threadMenu = defineFixture({
  width: 300,
  interact: (frame) => {
    const target = frame.querySelector('[data-thread-target]')
    target?.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: 65,
        clientY: 34,
        button: 2
      })
    )
  },
  render: () => (
    <div className="h-48 bg-worktree-sidebar p-2">
      <ThreadMenu done={false} action="Move to Done" onToggle={() => {}} onDelete={() => {}}>
        {sampleRow({ thread: first, depth: 0, collapsed: null })}
      </ThreadMenu>
    </div>
  )
})

const [lead, helper, reviewer, worker, other] = [first, ...rest]
const delegations = {
  [helper.paneKey]: { id: lead.paneKey, at: 3 },
  [reviewer.paneKey]: { id: helper.paneKey, at: 2 },
  [worker.paneKey]: { id: other.paneKey, at: 1 }
}
export const tree = defineFixture({
  width: 280,
  render: () => (
    <div className="flex h-72 flex-col bg-worktree-sidebar pb-2">
      <SidebarSectionHeader title="Threads" sectionId="threads" actions={null} />
      <ThreadList
        threads={[lead, helper, reviewer, worker, other]}
        doneThreads={[]}
        parents={delegations}
        isCollapsed={(thread) => thread === other}
        renderRow={sampleRow}
      />
    </div>
  )
})
