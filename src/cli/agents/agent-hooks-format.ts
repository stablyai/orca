import {
  getAgentHookConfigPaths,
  type ManagedHostAgentHookStatus,
  type RemoteAgentHookInstallStatus
} from '#shared/agent-hook-listener/configuration/agent-hook-types'

export type AgentHookCommandResult = {
  target?: string
  enabled: boolean
  settingsPath?: string
  appliedBy: 'runtime' | 'offline'
  statuses: RemoteAgentHookInstallStatus[]
  managedHosts?: ManagedHostAgentHookStatus[]
}

function formatAgentHookStatuses(
  statuses: readonly RemoteAgentHookInstallStatus[],
  indent = ''
): string {
  return statuses
    .map((status) => {
      const showDetail =
        status.detail &&
        (status.state === 'partial' ||
          status.state === 'error' ||
          status.state === 'skipped' ||
          status.failureKind === 'read')
      const paths = getAgentHookConfigPaths(status)
      const path = paths.length > 0 ? ` (${paths.join(', ')})` : ''
      return `${indent}${status.agent}: ${status.state}${path}${showDetail ? ` - ${status.detail}` : ''}`
    })
    .join('\n')
}

function formatManagedHostHookStatus(host: ManagedHostAgentHookStatus): string {
  if (host.state !== 'available') {
    return `SSH host ${host.environmentName} (${host.environmentId}): ${host.state}${host.detail ? ` - ${host.detail}` : ''}`
  }
  const lines = [
    `SSH host ${host.environmentName} (${host.environmentId}):`,
    `  agentStatusHooksEnabled: ${host.enabled ?? true}`,
    formatAgentHookStatuses(host.statuses ?? [], '  ')
  ]
  return lines.filter(Boolean).join('\n')
}

export function formatAgentHookCommandResult(result: AgentHookCommandResult): string {
  // The CLI and app panes may use different homes; identify the one this status describes.
  const statusSummary = formatAgentHookStatuses(result.statuses)
  const managedSummary = result.managedHosts?.map(formatManagedHostHookStatus).join('\n') ?? ''
  return [
    result.target ? `target: ${result.target}` : '',
    `agentStatusHooksEnabled: ${result.enabled}`,
    `appliedBy: ${result.appliedBy}`,
    result.settingsPath ? `settingsPath: ${result.settingsPath}` : '',
    statusSummary,
    managedSummary
  ]
    .filter(Boolean)
    .join('\n')
}
