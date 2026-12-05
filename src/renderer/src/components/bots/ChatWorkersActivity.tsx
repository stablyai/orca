import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useFocusedChatWorkers } from '@/lib/focused-chat-workers'
import { openOrchestrationWorker } from '@/lib/open-orchestration-worker'
import { canStopOrchestrationWorker } from '@/lib/stop-orchestration-worker'
import { sessionWorkerLook } from '@/lib/orchestration-session-worker-status'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../../../shared/agent-session/identity/orca-session-address'
import {
  sessionWorkerIsRunning,
  sessionWorkerNeverStarted,
  type OrchestrationSessionWorker
} from '../../../../shared/orchestration-session-workers'
import { ActivitySection, workersHeading } from './ActivitySection'
import { WorkerActivityRow } from './WorkerActivityRow'

/** The focused chat's workers: open ones (counted only while working), then those that ended; all under "Workers" once none is open. */
export function ChatWorkersActivity(): React.JSX.Element | null {
  const t = useTranslate()
  const { tab, target, workers } = useFocusedChatWorkers(true)
  const visibleWorkers = workers.filter((worker) => !worker.failureNotice?.acknowledged)
  if (!tab || visibleWorkers.length === 0) {
    return null
  }
  const chatName = tab.customLabel ?? tab.label
  const origin = t('bots.activity.startedIn', 'Started in {{name}}', { name: chatName })
  const running = visibleWorkers.filter(sessionWorkerIsRunning)
  const ended = visibleWorkers.filter((worker) => !sessionWorkerIsRunning(worker))
  const party =
    target.kind === 'local' && isOrcaSessionId(tab.entityId)
      ? formatOrcaSessionAddress(tab.entityId)
      : null
  const clearFailure = async (dispatchId: string, settlement: string): Promise<void> => {
    if (!party) {
      return
    }
    try {
      await callRuntimeRpc(target, 'orchestration.workerDockAcknowledge', {
        party,
        settlements: [{ dispatchId, settlement }],
        acknowledged: true
      })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }
  const row = (worker: OrchestrationSessionWorker): React.JSX.Element => {
    const notice = worker.failureNotice
    return (
      <WorkerActivityRow
        key={worker.dispatchId}
        dispatchId={worker.dispatchId}
        title={worker.title}
        dot={null}
        running={sessionWorkerIsRunning(worker)}
        origin={origin}
        coordinator={chatName}
        workspaceId={worker.worktreeId}
        worker={worker}
        canStop={canStopOrchestrationWorker(target)}
        target={target}
        settledAction={
          party && notice ? (
            <ClearWorkerFailure
              title={worker.title}
              onClear={() => clearFailure(worker.dispatchId, notice.settlement)}
            />
          ) : undefined
        }
        onOpen={
          sessionWorkerNeverStarted(worker)
            ? undefined
            : () => openOrchestrationWorker(worker, target)
        }
      />
    )
  }
  return (
    <div className="scrollbar-sleek flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-2 py-3">
      {running.length > 0 ? (
        <>
          <ActivitySection
            title={workersHeading(
              running.filter((worker) => sessionWorkerLook(worker).group === 'working').length
            )}
          >
            {running.map(row)}
          </ActivitySection>
          {ended.length > 0 ? (
            <ActivitySection title={t('bots.activity.completed', 'Completed')}>
              {ended.map(row)}
            </ActivitySection>
          ) : null}
        </>
      ) : (
        <ActivitySection title={workersHeading(0)}>{ended.map(row)}</ActivitySection>
      )}
    </div>
  )
}

function ClearWorkerFailure({
  title,
  onClear
}: {
  title: string
  onClear: () => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const [pending, setPending] = useState(false)
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      className="mt-1.5 mr-1 h-5 shrink-0"
      aria-label={t('components.native-chat.workerDock.clearName', 'Clear {{name}}', {
        name: title
      })}
      disabled={pending}
      onClick={() => {
        setPending(true)
        void onClear().finally(() => setPending(false))
      }}
    >
      {t('components.native-chat.workerDock.clear', 'Clear')}
    </Button>
  )
}
