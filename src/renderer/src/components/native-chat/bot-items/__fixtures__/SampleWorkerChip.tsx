// The chip over a sample chat's end while its workers run, as the app draws it.
import { useState } from 'react'
import { SAMPLE_BOT } from './sample-cast'
import { NativeChatBackgroundTasksStatus } from '../../tools/tasks/NativeChatBackgroundTasksStatus'
import { NativeChatWorkerDockFrame } from '../../tools/tasks/dock/NativeChatWorkerDockFrame'
import type { WorkerDockRowView } from '../../tools/tasks/dock/WorkerDockRow'

const TITLES = ['Print the open day signs', 'Check the serial numbers', 'Fill in the council form']

function runningWorker(title: string, index: number): WorkerDockRowView {
  const startedAt = Date.now() - (index + 3) * 60_000
  return {
    kind: 'worker',
    id: `sample-dock:${index}`,
    dispatchId: `sample-running-${index}`,
    source: SAMPLE_BOT.chatId,
    name: `Worker ${index + 1}`,
    title,
    model: null,
    agent: 'claude',
    state: 'running',
    changedAt: startedAt,
    startedAt,
    reason: null,
    settlement: null,
    resultId: null,
    stoppable: true,
    ownerActionsAvailable: true
  }
}

export function SampleWorkerChip({ count }: { count: number }): React.JSX.Element {
  const [rows] = useState(() => TITLES.slice(0, count).map(runningWorker))
  const [expanded, setExpanded] = useState(false)
  return (
    <NativeChatWorkerDockFrame overlay>
      <NativeChatBackgroundTasksStatus
        sessionId={SAMPLE_BOT.chatId}
        tasks={[]}
        settledTasks={[]}
        supportsTaskStop
        offersStopAll={false}
        stoppingTaskIds={new Set()}
        stoppingAll={false}
        indicatorActive
        isVisible
        expanded={expanded}
        onExpandedChange={setExpanded}
        onStop={() => {}}
        workerRows={new Map(rows.map((row) => [row.id, row]))}
        workerIdentities={rows}
        onWorkerAction={() => {}}
      />
    </NativeChatWorkerDockFrame>
  )
}
