import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import {
  canStopOrchestrationWorker,
  stopOrchestrationWorker
} from '@/lib/stop-orchestration-worker'
import {
  sessionWorkerIsRunning,
  type OrchestrationSessionWorker
} from '../../../../../../shared/orchestration-session-workers'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

/** Stop on the row that says a task went to the cloud, while its worker runs. */
export function NativeChatCloudWorkerStop({
  worker,
  target
}: {
  worker: OrchestrationSessionWorker | undefined
  target: RuntimeClientTarget | undefined
}): React.JSX.Element | null {
  const t = useTranslate()
  const [stopping, setStopping] = useState(false)
  if (
    !worker ||
    !target ||
    !sessionWorkerIsRunning(worker) ||
    !canStopOrchestrationWorker(target)
  ) {
    return null
  }
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      aria-label={t('bots.activity.stopWorker', 'Stop {{value0}}', { value0: worker.title })}
      disabled={stopping}
      onClick={() => {
        setStopping(true)
        void stopOrchestrationWorker(worker.dispatchId, target, worker.title ?? undefined).finally(
          () => setStopping(false)
        )
      }}
    >
      {t('bots.activity.stop', 'Stop')}
    </Button>
  )
}
