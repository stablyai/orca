import { compareAppVersions } from '#shared/app-lifecycle/identity/app-version'
import type { CliStatusCaller } from '#shared/orchestration/orchestration-caller-status'
import type { CliStatusResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { readOrcaCliVersion } from '../../cli-version'

export function formatCliStatus(status: CliStatusResult): string {
  return [
    ...(status.target && status.target.kind === 'environment'
      ? [`target: environment ${status.target.environment}`]
      : []),
    `appRunning: ${status.app.running}`,
    `pid: ${status.app.pid ?? 'none'}`,
    ...(status.app.restarting ? [formatRestarting(status.app.restarting)] : []),
    `desktopWindowStatus: ${status.app.desktopWindowStatus ?? 'unknown'}`,
    `runtimeState: ${status.runtime.state}`,
    `runtimeReachable: ${status.runtime.reachable}`,
    `runtimeConnectionState: ${status.runtime.connectionState ?? 'unknown'}`,
    `runtimeId: ${status.runtime.runtimeId ?? 'none'}`,
    `graphState: ${status.graph.state}`,
    ...serverVersionWarning(status),
    ...(status.runtime.degradations ?? []).map((degradation) => `degraded: ${degradation.message}`),
    ...(status.caller === undefined ? [] : [`orcaSessionId: ${formatStatusCaller(status.caller)}`])
  ].join('\n')
}

function serverVersionWarning(status: CliStatusResult): string[] {
  const { appVersion, reachable } = status.runtime
  if (status.target?.kind !== 'environment' || !reachable || typeof appVersion !== 'string') {
    return []
  }
  const serverVersion = appVersion.trim()
  const cliVersion = readOrcaCliVersion()?.trim()
  if (!cliVersion) {
    return []
  }
  const skew = compareAppVersions(serverVersion, cliVersion)
  if (skew === 0) {
    return []
  }
  const relation = skew < 0 ? 'older' : 'newer'
  return [
    `warning: The server runs Orca ${serverVersion}, ${relation} than this CLI (${cliVersion}).`
  ]
}

function formatStatusCaller(caller: CliStatusCaller): string {
  if ('refusal' in caller) {
    return `none (refused: ${caller.refusal.code})`
  }
  return `${caller.orcaSessionId}${caller.live ? '' : ' (not live)'}`
}

function formatRestarting(restarting: NonNullable<CliStatusResult['app']['restarting']>): string {
  const overdue = restarting.overdue ? ' (overdue: Orca may be down)' : ''
  return `restarting: ${restarting.reason} since ${restarting.since}${overdue}`
}
