import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { useAppStore } from '@/store'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { hoverRow } from '../../../../component-fixtures/hover-row'
import {
  FIXTURE_REPO,
  makeWorktree,
  seedWorkspaces,
  type WorkspaceSeed
} from '../../worktree-card-slot-fixture-seeds'
import WorktreeCard from '../../workspace-card/surface/WorktreeCard'
import { clearWorktreeAgentExpansionStateForTests } from '../../workspace-card/activity/worktree-card-agents-expansion-state'
import { closedThread } from '../closed-thread'
import type { SavedThread } from '../thread-record'
import { NO_UNIFIED_THREADS, useUnifiedThreads } from './unified-threads-store'

const now = Date.now()
const HOUR = 3_600_000
const seeds: WorkspaceSeed[] = [
  {
    id: 'unified-active',
    name: 'checkout-flow',
    agents: [
      { agentType: 'claude', state: 'working', minutesAgo: 2, prompt: 'Fix the failing totals' },
      { agentType: 'codex', state: 'done', minutesAgo: 12, message: 'Added the currency test' },
      { agentType: 'claude', state: 'done', minutesAgo: 50, message: 'Drafted the changelog' }
    ]
  },
  {
    id: 'unified-single',
    name: 'docs-refresh',
    agents: [{ agentType: 'claude', state: 'done', minutesAgo: 6, message: 'Updated the guide' }]
  },
  { id: 'unified-quiet', name: 'search-index', agents: [] }
]
const worktrees = seeds.map((seed) => makeWorktree(seed, now))

const TITLES = [
  'Rename the cart helpers',
  'Why is tax rounded twice when the order has more than one discount?',
  'Plan the refund screen'
]
const saved = (workspace: string, index: number): SavedThread => ({
  key: `${workspace}-${index}`,
  host: 'local',
  workspace,
  agent: index % 2 ? 'codex' : 'claude',
  title: TITLES[index % TITLES.length],
  at: now - (index + 3) * HOUR,
  chat: null,
  provider: `session-${index}`,
  pane: `gone-${index}`
})
const closedRows = (worktree: (typeof worktrees)[number], count: number) =>
  Array.from({ length: count }, (_, index) =>
    closedThread(saved(worktree.id, index), worktree, { repos: [FIXTURE_REPO] })
  )

function Cards(): React.JSX.Element {
  return (
    <div className="flex flex-col gap-0.5 bg-worktree-sidebar py-1.5 text-worktree-sidebar-foreground">
      {worktrees.map((worktree, index) => (
        <WorktreeCard
          key={worktree.id}
          worktree={worktree}
          repo={FIXTURE_REPO}
          isActive={index !== 1}
          nativeDragEnabled={false}
        />
      ))}
    </div>
  )
}

type Style = 'minimal' | 'pr' | 'classic' | 'compact'

function card(
  style: Style,
  options: {
    on?: boolean
    full?: boolean
    open?: boolean
    /** What the pointer rests on, once the rows are open. */
    hover?: string
    archived?: boolean
    closed?: number
    width?: number
  } = {}
) {
  const {
    on = true,
    full = false,
    open = false,
    hover,
    archived = false,
    closed = 3,
    width = 300
  } = options
  const settings: GlobalSettings = {
    ...getDefaultSettings('/home/test'),
    experimentalUnifiedSidebar: on,
    unifiedSidebarView: on ? { closedThreads: true } : undefined,
    experimentalNewWorktreeCardStyle: style === 'minimal' || style === 'pr',
    experimentalWorktreeCardV2: style === 'minimal',
    compactWorktreeCards: style === 'compact'
  }
  return defineFixture({
    width,
    setup: () => {
      clearWorktreeAgentExpansionStateForTests()
      seedWorkspaces(seeds, now)
      useAppStore.setState({ settings, agentActivityDisplayMode: full ? 'full' : 'compact' })
      const panes = [...useAppStore.getState().agentStatusByPaneKey.keys()]
      useUnifiedThreads.setState(
        on
          ? {
              ...NO_UNIFIED_THREADS,
              projection: useAppStore.getState().agentStatusByPaneKey.projection,
              actions: {
                open: () => {},
                archive: () => {},
                restore: () => {},
                remove: () => {},
                snooze: async () => true,
                wake: () => {}
              },
              threadPanes: new Map(panes.map((key) => [key, 'open'])),
              archivedPanes: new Map(archived ? [[worktrees[0].id, new Set([panes[1]])]] : []),
              earlier: new Map([
                [getWorktreeHostIdentity(worktrees[0]), closedRows(worktrees[0], closed)],
                [getWorktreeHostIdentity(worktrees[2]), closedRows(worktrees[2], 2)]
              ])
            }
          : NO_UNIFIED_THREADS
      )
    },
    render: () => <Cards />,
    interact: open
      ? async (frame) => {
          // The closed threads fold with the agents, so those open first.
          for (const toggles of [
            '[data-worktree-agent-mark-stack], .compact-agent-summary-panel button[aria-expanded=false]',
            '[data-earlier-threads-toggle][aria-expanded=false]'
          ]) {
            frame.querySelectorAll<HTMLButtonElement>(toggles).forEach((button) => button.click())
            await new Promise(requestAnimationFrame)
          }
          if (hover) {
            await hoverRow(frame, hover)
          }
        }
      : undefined
  })
}

export const minimal = card('minimal')
export const minimalOff = card('minimal', { on: false })
export const minimalOpen = card('minimal', { open: true })
export const closedThreadHoverCard = card('minimal', {
  open: true,
  hover: `[aria-label="${TITLES[1]}"]`
})
export const minimalManyClosed = card('minimal', { open: true, closed: 12 })
export const minimalFull = card('minimal', { full: true })
export const minimalArchived = card('minimal', { full: true, archived: true })
export const prFocused = card('pr')
export const prFocusedOff = card('pr', { on: false })
export const prFocusedFull = card('pr', { full: true, open: true })
export const classic = card('classic')
export const classicOff = card('classic', { on: false })
export const classicFull = card('classic', { full: true })
export const minimalNarrow = card('minimal', { open: true, width: 220 })
export const prFocusedOpen = card('pr', { open: true })
export const classicOpen = card('classic', { open: true })
export const compactOpen = card('compact', { open: true })
export const compact = card('compact')
export const compactOff = card('compact', { on: false })
