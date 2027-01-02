import { useCallback } from 'react'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { useTranslate } from '@/i18n/use-translate'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import { useWorktreeAgentRows } from '@/components/sidebar/workspace-card/activity/useWorktreeAgentRows'
import { HostRunLocationChip } from '../../../host-run-location/HostRunLocationChip'
import { selectTabExecutionHostId } from '../../../host-run-location/use-host-run-location'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

type WorkerRow = Pick<DashboardAgentRow, 'entry' | 'rowSource' | 'tab'>

function isWorkerRow(row: WorkerRow): boolean {
  return Boolean(row.entry.orchestration) && row.rowSource !== 'subagent'
}

/** The host an agent row's tab runs on, from its own tab, its PTY, then its workspace. */
function selectAgentRowHostId(state: AppState, row: WorkerRow): ExecutionHostId {
  const { worktreeId, id } = row.tab
  const tab = state.unifiedTabsByWorktree[worktreeId]?.find(
    (candidate) => candidate.entityId === id || candidate.id === id
  )
  return selectTabExecutionHostId(state, worktreeId, {
    executionHostId: tab?.executionHostId,
    terminalTabId: id
  })
}

/** "Runs on {{name}}" for an orchestration worker's row; null for any other row. */
export function useWorkerRowRunsOn(row: WorkerRow): string | null {
  const t = useTranslate()
  const worker = isWorkerRow(row)
  const name = useAppStore(
    useCallback(
      (s: AppState) =>
        worker ? selectExecutionHostDisplayLabel(s, selectAgentRowHostId(s, row), { t }) : null,
      [worker, row, t]
    )
  )
  return name === null ? null : t('hostRunLocation.runsOn', 'Runs on {{name}}', { name })
}

/** Where a workspace's orchestration worker runs, shown even on this computer so a parent's children scan by host. */
export function WorkerHostChip({ worktreeId }: { worktreeId: string }): React.JSX.Element | null {
  const worker = useWorktreeAgentRows(worktreeId).find(isWorkerRow)
  const hostId = useAppStore(
    useCallback((s: AppState) => (worker ? selectAgentRowHostId(s, worker) : null), [worker])
  )
  return hostId ? (
    <HostRunLocationChip hostId={hostId} className="h-4 max-w-full min-w-0 shrink px-1" />
  ) : null
}
