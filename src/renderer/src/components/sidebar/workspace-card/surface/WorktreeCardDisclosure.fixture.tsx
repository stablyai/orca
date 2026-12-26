import { useAppStore } from '@/store'
import { applySleepingMailWorktrees } from '@/attention/sleeping-mail-worktrees'
import { recordHeldBrowserPagePrompt } from '@/components/browser-pane/page-prompts/browser-page-prompt-held-state'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { lineageChildRef } from '../../../../../../shared/sidebar-list/sections/row-builders'
import {
  FIXTURE_REPO,
  makeWorktree,
  seedWorkspaces,
  type WorkspaceSeed
} from '../../worktree-card-slot-fixture-seeds'
import WorktreeCard from './WorktreeCard'

const now = Date.now()
const seeds: WorkspaceSeed[] = [
  {
    id: 'disclosure-single',
    name: 'single-agent',
    agents: [{ agentType: 'claude', state: 'done', minutesAgo: 6, message: 'Finished the review' }]
  },
  {
    id: 'disclosure-many',
    name: 'six-agents',
    agents: [
      { agentType: 'claude', state: 'done', minutesAgo: 4, message: 'Finished the design' },
      { agentType: 'codex', state: 'working', minutesAgo: 2, prompt: 'Run the checks' },
      { agentType: 'claude', state: 'blocked', minutesAgo: 1, prompt: 'Choose the layout' },
      { agentType: 'codex', state: 'waiting', minutesAgo: 3, prompt: 'Review the result' },
      { agentType: 'claude', state: 'done', minutesAgo: 8, message: 'Updated the docs' },
      { agentType: 'codex', state: 'done', minutesAgo: 9, message: 'Checked the types' }
    ]
  },
  { id: 'disclosure-quiet', name: 'no-agents', agents: [] }
]
const worktrees = seeds.map((seed) => makeWorktree(seed, now))

function Cards({ showProjectName = false }: { showProjectName?: boolean }) {
  return (
    <div className="flex flex-col gap-0.5 bg-worktree-sidebar py-1.5 text-worktree-sidebar-foreground">
      {worktrees.map((worktree) => (
        <WorktreeCard
          key={worktree.id}
          worktree={worktree}
          repo={FIXTURE_REPO}
          isActive={false}
          showProjectName={showProjectName}
          nativeDragEnabled={false}
        />
      ))}
    </div>
  )
}

export const collapsed = defineFixture({
  width: 320,
  setup: () => seedWorkspaces(seeds, now),
  render: () => <Cards />
})

export const expanded = defineFixture({
  ...collapsed,
  interact: (frame) => {
    frame
      .querySelectorAll<HTMLButtonElement>('[data-worktree-agent-mark-stack]')
      .forEach((button) => button.click())
  }
})

export const narrow = defineFixture({ ...collapsed, width: 220 })

export const pendingPrompts = defineFixture({
  ...collapsed,
  setup: () => {
    seedWorkspaces(seeds, now)
    recordHeldBrowserPagePrompt('fixture-pending-page', 'disclosure-single')
    applySleepingMailWorktrees({ worktreeIds: ['disclosure-quiet'] })
  }
})

export const projectName = defineFixture({
  ...collapsed,
  render: () => <Cards showProjectName />
})

export const childAgents = defineFixture({
  ...collapsed,
  setup: () => {
    seedWorkspaces(seeds, now)
    useAppStore.setState((state) => {
      const entries = [...state.agentStatusByPaneKey].filter(
        ([, entry]) => entry.worktreeId === 'disclosure-many'
      )
      const parentPaneKey = entries[0][0]
      return {
        agentStatusByPaneKey: state.agentStatusByPaneKey.replace(
          entries.slice(1).map(([key, entry]) => [
            key,
            {
              ...entry,
              orchestration: { taskId: key, dispatchId: key, parentPaneKey }
            }
          ])
        ),
        agentStatusEpoch: state.agentStatusEpoch + 1
      }
    })
  }
})

const REMOTE_REPO = { ...FIXTURE_REPO, executionHostId: 'runtime:env-sample' as const }

/** Every item the details row can hold; `project` adds the name badge Pinned and ungrouped cards show. */
function crowdedCard({
  width,
  project,
  host,
  label = true
}: {
  width: number
  project?: string
  host?: string
  label?: boolean
}) {
  const repo = { ...(host ? REMOTE_REPO : FIXTURE_REPO), ...(project && { displayName: project }) }
  return defineFixture({
    // ComponentFixtureFrame adds p-4 (32px) around the rendered sidebar slice.
    width: width + 32,
    setup: () => {
      seedWorkspaces(seeds, now)
      useAppStore.setState({
        repos: [repo],
        worktreeCardProperties: [
          'status',
          'inline-agents',
          'host',
          'pr',
          ...(label ? (['branch'] as const) : [])
        ]
      })
    },
    render: () => (
      <div className="bg-worktree-sidebar py-1.5 text-worktree-sidebar-foreground">
        <WorktreeCard
          worktree={{ ...worktrees[1], linkedPR: 412 }}
          repo={repo}
          isActive={false}
          showProjectNameBadge={project !== undefined}
          hostContextLabel={host}
          lineageChildCount={1}
          lineageChildRefs={[lineageChildRef(worktrees[2], repo)]}
          onLineageToggle={() => {}}
          nativeDragEnabled={false}
        />
      </div>
    )
  })
}

export const crowded = crowdedCard({ width: 220, host: 'devbox' })
export const crowdedExpanded = defineFixture({ ...crowded, interact: expanded.interact })
export const pinned220 = crowdedCard({ width: 220, project: 'garden-planner' })
export const pinned280 = crowdedCard({ width: 280, project: 'garden-planner' })
export const pinnedRemote320 = crowdedCard({
  width: 320,
  project: 'garden-planner',
  host: 'windows-high-spec'
})

export const noLabel220 = crowdedCard({ width: 220, label: false })

export const sendTargetPicker = defineFixture({
  ...collapsed,
  setup: () => {
    seedWorkspaces(seeds, now)
    useAppStore.getState().openAgentSendPopoverTargetMode({
      id: 'fixture-send-target',
      worktreeId: 'disclosure-many',
      prompt: 'Sample note',
      source: 'diff-notes',
      label: 'Sample note',
      launchSource: 'notes_send'
    })
  }
})
