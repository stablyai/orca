import { runProcess } from '@orca/process-host'
import type { CodexConnectionDiagnostics } from '#shared/agent-accounts/codex/codex-connection-diagnostics'
import { withConfiguredProxyEnv } from '../network/configured-proxy-child-env'
import { readWindowsDiscoveryPath } from '../pty/environment/windows-app-path'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import { resolveGuestNativeProgramAsync } from '../wsl/filesystem/wsl-guest-windows-drive-path'
import { parseCodexConnectionChecks } from './agent-codex-doctor-report'
import { buildLocalPreflightEnv } from './preflight-local-env'
import { getPreflightWslTarget, type PreflightRuntimeContext } from './preflight-runtime-target'
import { runPreflightCommandInWsl } from './preflight-wsl-command'
import { assertAgentDetectionHostRunning } from './workspace-agent-detection'

const ARGS = ['doctor', '--json', '--network-only']
const TIMEOUT_MS = 15_000
const MAX_OUTPUT_BYTES = 256 * 1024

export async function diagnoseCodexConnection(
  context?: PreflightRuntimeContext
): Promise<CodexConnectionDiagnostics | null> {
  await assertAgentDetectionHostRunning({ kind: 'local', context })
  const wsl = getPreflightWslTarget(context)
  if (context && !wsl) {
    return null
  }
  if (wsl) {
    const command = ['codex', ...ARGS].map(quotePosixShell).join(' ')
    try {
      const output = await runPreflightCommandInWsl(wsl, command, TIMEOUT_MS, {
        maxOutputBytes: MAX_OUTPUT_BYTES
      })
      return parseCodexConnectionChecks(output.stdout)
    } catch (error) {
      if (
        error instanceof Error &&
        'stdout' in error &&
        typeof error.stdout === 'string' &&
        'timedOut' in error &&
        error.timedOut === false &&
        'outputTruncated' in error &&
        error.outputTruncated === false
      ) {
        return parseCodexConnectionChecks(error.stdout)
      }
      return null
    }
  }
  const result = await runNativeCodexDoctor()
  // Codex can emit a complete report and exit nonzero when a check fails.
  return result && !result.timedOut && !result.outputTruncated
    ? parseCodexConnectionChecks(result.stdout)
    : null
}

async function runNativeCodexDoctor() {
  const env = await buildLocalPreflightEnv()
  const program = await resolveGuestNativeProgramAsync('codex', {
    pathEnv: (env && readWindowsDiscoveryPath(env)) ?? env?.PATH ?? env?.Path
  })
  if (!program) {
    return null
  }
  return runProcess({
    program,
    args: ARGS,
    env: withConfiguredProxyEnv(env),
    timeoutMs: TIMEOUT_MS,
    maxOutputBytes: MAX_OUTPUT_BYTES,
    killOnOutputLimit: true,
    terminationBarrier: true
  })
}
