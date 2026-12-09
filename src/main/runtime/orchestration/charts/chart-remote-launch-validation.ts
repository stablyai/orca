import type {
  ChartSeat,
  OrchestrationChartBlueprint
} from '../../../../shared/orchestration/charts/chart-schema'
import { OrchestrationError } from '../orchestration-error'

/**
 * Validates paired-host seat launch config before Run/Task rows are persisted so
 * remote placement errors fail cleanly without partial local state.
 */
export function validateRemoteChartSeat(seat: ChartSeat): void {
  if (!seat.hostEnvironmentId) {
    return
  }
  if (seat.agentId === 'auto') {
    throw new OrchestrationError(
      'agent_unconfigured',
      `Seat "${seat.role}" targets paired host "${seat.hostEnvironmentId}" and requires an explicit agent (not "auto").`
    )
  }
  if (seat.workspaceMode === 'new-child' || seat.workspaceMode === 'new-top-level') {
    if (!seat.remoteRepoId?.trim()) {
      throw new OrchestrationError(
        'invalid_chart',
        `Seat "${seat.role}" on paired host "${seat.hostEnvironmentId}" uses "${seat.workspaceMode}" and requires a remoteRepoId selector.`
      )
    }
    return
  }
  if (!seat.existingWorkspaceId?.trim()) {
    throw new OrchestrationError(
      'invalid_chart',
      seat.workspaceMode === 'current'
        ? `Seat "${seat.role}" targets paired host "${seat.hostEnvironmentId}" with workspaceMode "current"; specify an exact remote workspace via existingWorkspaceId or switch to "new-child"/"new-top-level" with remoteRepoId.`
        : `Seat "${seat.role}" on paired host "${seat.hostEnvironmentId}" uses "existing" and requires existingWorkspaceId.`
    )
  }
}

export function validateRemoteChartSeatsBeforeStart(blueprint: OrchestrationChartBlueprint): void {
  for (const seat of blueprint.seats) {
    validateRemoteChartSeat(seat)
  }
}
