import { useCallback } from 'react'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { formatAgentToolPreviewLine } from '#shared/agent-status/presentation/agent-tool-preview'
import type { WorkerDockRowView } from './WorkerDockRow'

/** The tool an orchestration worker is running, read from the status its own pane reports. */
export function useWorkerDockLiveTool(row: WorkerDockRowView | undefined): string {
  const paneKey = row?.kind === 'worker' && row.state === 'running' ? row.paneKey : undefined
  const dispatchId = row?.dispatchId
  const read = useCallback(
    (statuses: AppState['agentStatusByPaneKey']) => {
      const status = paneKey ? statuses.get(paneKey) : undefined
      const reused = status?.orchestration && status.orchestration.dispatchId !== dispatchId
      return status?.state === 'working' && !reused
        ? formatAgentToolPreviewLine(status, false, true)
        : ''
    },
    [paneKey, dispatchId]
  )
  return useAppStoreKeyWhen(paneKey !== undefined, 'agentStatusByPaneKey', read, '')
}
