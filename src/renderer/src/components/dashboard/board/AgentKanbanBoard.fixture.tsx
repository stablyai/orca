import { useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import type {
  DashboardBucket,
  DashboardCard
} from '#shared/agent-status/presentation/dashboard-snapshot'
import { AgentKanbanBoard } from './AgentKanbanBoard'

function card(
  id: string,
  bucket: DashboardBucket,
  repoName: string,
  minutesAgo: number
): DashboardCard {
  const changedAt = Date.now() - minutesAgo * 60_000
  return {
    paneKey: id,
    ptyId: null,
    agentType: 'codex',
    bucket,
    dotState: bucket === 'attention' ? 'blocked' : bucket,
    task: `Example task ${id}`,
    repoId: repoName,
    worktreeId: id,
    tabId: id,
    leafId: null,
    repoName,
    worktreeName: `workspace-${id}`,
    startedAt: changedAt,
    finishedAt: bucket === 'done' ? changedAt : null,
    stateChangedAt: changedAt,
    unseen: bucket !== 'working'
  }
}

const CARDS = [
  card('question', 'attention', 'web', 1),
  card('running', 'working', 'web', 2),
  // Enough finished cards that the lane list virtualizes the older ones.
  ...Array.from({ length: 40 }, (_, i) => card(`done-${i}`, 'done', i % 2 ? 'web' : 'api', i + 3))
]

function Board(): React.JSX.Element {
  const [cards, setCards] = useState(CARDS)
  return (
    <AgentKanbanBoard
      snapshot={{ generatedAt: 1, cards, showIdle: true }}
      containerClassName="h-[420px] w-full"
      onAckAgents={(reads) =>
        setCards((current) =>
          current.map((entry) =>
            reads.some((read) => read.paneKey === entry.paneKey)
              ? { ...entry, unseen: false, bucket: entry.bucket === 'done' ? 'idle' : entry.bucket }
              : entry
          )
        )
      }
    />
  )
}

export const unreadDone = defineFixture({ width: 1200, render: () => <Board /> })

export const markedAllRead = defineFixture({
  width: 1200,
  render: () => <Board />,
  // Only the Done column header has a button; its label follows the browser locale.
  interact: (frame) => frame.querySelector<HTMLButtonElement>('section header button')?.click()
})
