export const MACBOOK_RUNNER_FEATURE_FLAG = 'QUIBO_MACBOOK_RUNNER'
export const MAX_MACBOOK_WORKERS = 2

export type MacBookRunnerTarget = {
  readonly machineId: string
  readonly tailscaleHost: string
  readonly port: number
  readonly maxWorkers: number
}

export type MacBookRunnerState =
  | { readonly enabled: false; readonly reason: string }
  | {
      readonly enabled: true
      readonly target: MacBookRunnerTarget
      readonly rpcUrl: string
    }

export function isValidTailscaleHost(host: string): boolean {
  const trimmed = host.trim().toLowerCase()
  if (trimmed.endsWith('.ts.net') && trimmed.length > '.ts.net'.length) {
    return true
  }
  return /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(trimmed)
}

/**
 * Feature-flagged Phase 4 MacBook remote runner configuration.
 * Disabled by default unless QUIBO_MACBOOK_RUNNER=1 AND a valid Tailscale host is configured.
 * Never opens public ports and never uses Orca Cloud.
 */
export function resolveMacBookRunnerState(
  env: NodeJS.ProcessEnv = process.env
): MacBookRunnerState {
  const flag = env[MACBOOK_RUNNER_FEATURE_FLAG]?.trim().toLowerCase()
  if (flag !== '1' && flag !== 'true') {
    return {
      enabled: false,
      reason: `Feature flag ${MACBOOK_RUNNER_FEATURE_FLAG} is off`
    }
  }

  const host = env.QUIBO_MACBOOK_TAILSCALE_HOST?.trim()
  if (!host || !isValidTailscaleHost(host)) {
    return {
      enabled: false,
      reason:
        'Missing or non-Tailscale QUIBO_MACBOOK_TAILSCALE_HOST (.ts.net or 100.64.0.0/10 required)'
    }
  }

  const parsedPort = Number.parseInt(env.QUIBO_MACBOOK_ORCAD_PORT ?? '17745', 10)
  const port =
    Number.isFinite(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 17745

  const parsedWorkers = Number.parseInt(env.QUIBO_MACBOOK_MAX_WORKERS ?? '2', 10)
  const maxWorkers = Math.max(
    1,
    Math.min(MAX_MACBOOK_WORKERS, Number.isFinite(parsedWorkers) ? parsedWorkers : 2)
  )

  return {
    enabled: true,
    target: {
      machineId: env.QUIBO_MACBOOK_MACHINE_ID?.trim() || 'macbook-local',
      tailscaleHost: host,
      port,
      maxWorkers
    },
    rpcUrl: `ws://${host}:${port}`
  }
}
