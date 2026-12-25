import type {
  CodexConnectionCheck,
  CodexConnectionDiagnostics
} from '#shared/agent-accounts/codex/codex-connection-diagnostics'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function connectionCheck(checks: unknown, id: string): CodexConnectionCheck {
  const check = Array.isArray(checks)
    ? checks.find((entry: unknown) => isRecord(entry) && entry.id === id)
    : isRecord(checks) && Object.hasOwn(checks, id)
      ? checks[id]
      : undefined
  switch (isRecord(check) ? check.status : undefined) {
    case 'ok':
      return 'passed'
    case 'warning':
      return 'warning'
    case 'fail':
      return 'failed'
    default:
      return 'not-checked'
  }
}

export function parseCodexConnectionChecks(stdout: string): CodexConnectionDiagnostics | null {
  try {
    const report: unknown = JSON.parse(stdout)
    if (!isRecord(report)) {
      return null
    }
    const http = connectionCheck(report.checks, 'network.provider_reachability')
    const websocket = connectionCheck(report.checks, 'network.websocket_reachability')
    return http === 'not-checked' && websocket === 'not-checked' ? null : { http, websocket }
  } catch {
    return null
  }
}
