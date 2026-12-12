import { defineFixture } from '../../../../../component-fixtures/component-fixture'
import { NativeChatBackgroundTasksStatus } from '../NativeChatBackgroundTasksStatus'
import { workerDockFixturePane } from './worker-dock-pane-fixture'
import type { SessionBoundTerminal } from './session-bound-terminals'

const SESSION_ID = '11111111-1111-4111-8111-111111111111'
const minutesAgo = (count: number) => Date.now() - count * 60_000
const noop = () => {}

const BOUND_TERMINALS: readonly SessionBoundTerminal[] = [
  {
    tabId: '22222222-2222-4222-8222-222222222222',
    worktreeId: 'wt-1',
    leafId: 'leaf-1',
    title: 'PR #42 · orca · CI watcher',
    running: true,
    isPinned: false,
    createdAt: minutesAgo(4)
  },
  {
    tabId: '33333333-3333-4333-8333-333333333333',
    worktreeId: 'wt-1',
    leafId: 'leaf-2',
    title: 'pnpm dev (preview server)',
    running: true,
    isPinned: false,
    createdAt: minutesAgo(12)
  }
]

function renderChatWithBoundTerminals(expanded: boolean) {
  return workerDockFixturePane(
    <NativeChatBackgroundTasksStatus
      sessionId={SESSION_ID}
      tasks={[]}
      settledTasks={[]}
      supportsTaskStop={false}
      offersStopAll={false}
      stoppingTaskIds={new Set()}
      stoppingAll={false}
      indicatorActive={false}
      isVisible
      expanded={expanded}
      onExpandedChange={noop}
      onStop={noop}
      boundTerminals={BOUND_TERMINALS}
      onOpenBoundTerminal={noop}
      onCloseBoundTerminal={noop}
    />
  )
}

export const collapsedChip = defineFixture({
  width: 560,
  render: () => renderChatWithBoundTerminals(false)
})

export const expandedRoster = defineFixture({
  width: 560,
  render: () => renderChatWithBoundTerminals(true)
})
