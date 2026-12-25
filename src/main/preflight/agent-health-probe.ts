import type {
  AgentHealthCheck,
  AgentHealthProvider,
  AgentHealthSnapshot,
  AgentHealthState
} from '#shared/agent-accounts/agent-health'
import { parseCliVersion } from '#shared/app-lifecycle/identity/app-version'
import { resolveGuestNativeProgramAsync } from '../wsl/filesystem/wsl-guest-windows-drive-path'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import { execLocalPreflightCommandOrThrow } from './preflight-command-exec'
import { buildLocalPreflightEnv } from './preflight-local-env'
import { getPreflightWslTarget } from './preflight-runtime-target'
import { runPreflightCommandInWsl } from './preflight-wsl-command'
import {
  assertAgentDetectionHostRunning,
  type AgentDetectionHost
} from './workspace-agent-detection'
import { parseCodexDoctorReport } from './agent-codex-doctor-report'

const TIMEOUT_MS = 12_000

function diagnosticHealth(checks: readonly AgentHealthCheck[]): AgentHealthState {
  if (checks.some((check) => check.status === 'failed')) {
    return 'unhealthy'
  }
  if (checks.some((check) => check.status === 'warning')) {
    return 'degraded'
  }
  return checks.length > 0 ? 'healthy' : 'unknown'
}

export async function probeAgentProviderHealth(
  provider: AgentHealthProvider,
  host: AgentDetectionHost
): Promise<AgentHealthSnapshot> {
  const unknown: AgentHealthSnapshot = {
    provider,
    cliStatus: 'unknown',
    version: null,
    health: 'unknown',
    checks: []
  }
  if (host.kind !== 'local') {
    return unknown
  }
  await assertAgentDetectionHostRunning(host)
  const wslTarget = getPreflightWslTarget(host.context)
  const env = wslTarget ? undefined : await buildLocalPreflightEnv()
  const command = wslTarget
    ? provider
    : await resolveGuestNativeProgramAsync(provider, { pathEnv: env?.PATH ?? env?.Path })
  if (!command) {
    return { ...unknown, cliStatus: 'unavailable', checks: [{ id: 'cli', status: 'failed' }] }
  }
  const run = (args: string[]) =>
    wslTarget
      ? runPreflightCommandInWsl(
          wslTarget,
          [command, ...args].map(quotePosixShell).join(' '),
          TIMEOUT_MS
        )
      : execLocalPreflightCommandOrThrow(command, args, {
          env,
          configuredProxy: true,
          terminationBarrier: true,
          timeoutMs: TIMEOUT_MS
        })

  if (provider === 'codex') {
    const output = await run(['doctor', '--json']).then(
      (result) => result.stdout,
      (error: unknown) =>
        error instanceof Error && 'stdout' in error && typeof error.stdout === 'string'
          ? error.stdout
          : ''
    )
    const report = parseCodexDoctorReport(output)
    if (report) {
      return {
        provider,
        cliStatus: 'available',
        version: report.currentVersion,
        health: diagnosticHealth(report.checks),
        checks: [{ id: 'cli', status: 'ok' }, ...report.checks]
      }
    }
  }

  try {
    const { stdout, stderr } = await run(['--version'])
    return {
      ...unknown,
      cliStatus: 'available',
      version: parseCliVersion(`${stdout}\n${stderr}`),
      checks: [{ id: 'cli', status: 'ok' }]
    }
  } catch (error) {
    const missing =
      error instanceof Error &&
      'code' in error &&
      (error.code === 'ENOENT' || (wslTarget && error.code === 127))
    return missing
      ? { ...unknown, cliStatus: 'unavailable', checks: [{ id: 'cli', status: 'failed' }] }
      : unknown
  }
}
