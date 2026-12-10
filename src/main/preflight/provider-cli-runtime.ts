import type { WslPreflightTarget } from '../ipc/preflight/preflight-wsl-agent-detection'
import {
  getPreflightWslTarget,
  type PreflightRuntimeContext
} from '../ipc/preflight/preflight-runtime-target'
import { isCliSelectionStale } from '../ipc/command-path/command-path-resolver'
import {
  findRunnableLocalCommand,
  isCommandAvailable
} from '../ipc/preflight/preflight-command-exec'

type ProviderCliStatus = { installed: boolean; authenticated: boolean | null }

/** A CLI verdict and, on the local path, the exact copy that produced it. */
type CommandRuntime = {
  installed: boolean
  wslTarget?: WslPreflightTarget
  binary?: string
  absent?: boolean
}

export async function detectCommandRuntime(
  command: 'git' | 'gh' | 'glab',
  context?: PreflightRuntimeContext
): Promise<CommandRuntime> {
  const wslTarget = getPreflightWslTarget(context)
  if (wslTarget) {
    return (await isCommandAvailable(command, wslTarget))
      ? { installed: true, wslTarget }
      : { installed: false }
  }
  // Pin auth to the copy that passed --version, so PATH cannot select the dead shim again.
  const probe = await findRunnableLocalCommand(command, { terminationBarrier: command !== 'git' })
  return probe.status === 'available'
    ? { installed: true, binary: probe.binary }
    : { installed: false, absent: probe.status === 'absent' }
}

export async function readProviderCliStatus(
  command: 'gh' | 'glab',
  isAuthenticated: ((probe: CommandRuntime) => Promise<boolean>) | null,
  context: PreflightRuntimeContext | undefined,
  previous: ProviderCliStatus | undefined
): Promise<{ status: ProviderCliStatus; absent?: boolean }> {
  // A refreshed PATH can invalidate the selected executable for a signed-in CLI.
  if (previous?.authenticated && (process.platform === 'win32' || !isCliSelectionStale(command))) {
    return { status: previous }
  }
  const probe = await detectCommandRuntime(command, context)
  return {
    status: {
      installed: probe.installed,
      authenticated: isAuthenticated ? probe.installed && (await isAuthenticated(probe)) : null
    },
    absent: probe.absent
  }
}
