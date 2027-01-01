/** Sorts a WSL host's setup or connect failure into a fixed reason by error type and code, never by text. */
import type {
  WslHostFailureReason,
  WslHostHang,
  WslHostWslError
} from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-reason'
import { sshFailureChain } from '../../../managed-server/install/orcad-remote-context'
import { hostServerFailureCode } from '../../../ssh/host-server/ssh-host-server-connect-events'
import {
  EXEC_SLEPT_LATE_MS,
  execHangOf,
  isSshCommandExitError,
  type SshCommandExitError
} from '../../../ssh/remote-exec/remote-exec-command'
import {
  WslDistroNotRegisteredError,
  WslDistroVersion1Error
} from '../../discovery/wsl-distro-unsupported'
import { outsideWslUserAct } from '../../discovery/wsl-user-act-scope'
import type { WslOrcadConnectIntent } from '../../orcad/connection/wsl-orcad-connection-status'
import { isWslHostFailureExitCode, readWslErrorCode } from '../../execution/wsl-process-failure'
import { notedWslHostFailure } from '../wsl-host-failure-note'

const BY_NAME = new Map<string, WslHostFailureReason>([
  ['WslDistroNotRunningError', 'distro_stopped'],
  ['WslDistroConfirmedStoppedError', 'distro_stopped'],
  ['WslDistroStoppedInSetUpError', 'distro_stopped'],
  ['WslDistroStoppedMeanwhileError', 'distro_stopped'],
  ['WslDistroUnverifiableConnectError', 'wsl_not_ready'],
  ['WslDistroNotInstalledError', 'distro_missing'],
  ['WslDistroReplacedError', 'distro_replaced'],
  ['WslOrcadConnectionSupersededError', 'interrupted'],
  ['WslOrcadNotInstalledError', 'not_connected'],
  ['WslOrcadUnrecordedInstanceError', 'leftover_server'],
  ['WslSetAsideRefusedError', 'leftover_server'],
  ['WslOrcadIdentityUnverifiedError', 'pairing'],
  ['WslHostAccountChangedError', 'pairing'],
  ['WslHostPairedAccountMissingError', 'pairing'],
  ['OrcadCrashLoopError', 'server_start']
])

const BY_SERVER_CODE = new Map<string, WslHostFailureReason>([
  ['node_download_blocked', 'node_download'],
  ['disk_full', 'disk'],
  ['timeout', 'connect_timeout'],
  ['ssh_exec_timeout', 'connect_timeout'],
  ['contact_lost', 'contact_lost'],
  ['tunnel_failed', 'contact_lost'],
  ['install_lock_failed', 'install_locked'],
  ['readiness_failed', 'server_start'],
  ['launch_blocked', 'server_start'],
  ['candidate_launch_failed', 'server_start'],
  ['pairing_failed', 'pairing'],
  ['permission_denied', 'permission_denied'],
  ['cancelled', 'interrupted'],
  ['remote_command_failed', 'command_failed'],
  ['unsupported_host', 'distro_unsupported'],
  ['libc_unidentified', 'distro_unsupported'],
  ['artifacts_unavailable', 'server_files_missing'],
  ['runtime_self_test', 'runtime_failed'],
  ['runtime_missing_library', 'runtime_failed'],
  ['runtime_noexec', 'runtime_failed'],
  ['native_preflight', 'runtime_failed'],
  ['candidate_preflight_failed', 'runtime_failed'],
  ['candidate_preflight_unanswered', 'runtime_failed']
])

export function wslHostFailureReason(error: unknown): WslHostFailureReason {
  const chain = sshFailureChain(error)
  for (const node of chain) {
    const known = notedWslHostFailure(node) ?? wslFailure(node)
    if (known) {
      return known
    }
  }
  const code = hostServerFailureCode(error, chain)
  const reason = code ? BY_SERVER_CODE.get(code) : undefined
  if (reason) {
    return reason
  }
  return chain.some((node) => node instanceof Error && node.name === 'WslOrcadLaunchDeferredError')
    ? 'update_waiting'
    : 'other'
}

/** Set when a command of the set-up got no answer within its limit. */
export function wslHostHangOf(error: unknown): { hang?: WslHostHang } {
  for (const node of sshFailureChain(error)) {
    const hang = execHangOf(node)
    if (hang) {
      return { hang: { where: hang.where, timer: hangTimer(hang.lateMs) } }
    }
  }
  return {}
}

/** What telemetry adds to the reason. Only WSL's own failure to start a command has a `wslError`. */
export function wslHostFailureDetails(error: unknown): {
  hang?: WslHostHang
  wslError?: WslHostWslError
} {
  const failed = sshFailureChain(error).find(isWslStartFailure)
  return {
    ...wslHostHangOf(error),
    ...(failed ? { wslError: readWslErrorCode(failed.stdout, failed.stderr) } : {})
  }
}

/** wsl.exe's own failure exit: nothing ran in the distro. */
function isWslStartFailure(node: object): node is SshCommandExitError {
  return isSshCommandExitError(node) && isWslHostFailureExitCode(node.exitCode)
}

/** The PC slept or Orca was frozen while a command waited: its time limit says nothing about WSL. */
export function sleptDuringWslHostSetUp(hang: WslHostHang | undefined): boolean {
  return hang !== undefined && hang.timer !== 'on_time'
}

/** The user's own set-up, cut off by a sleep, once more; the distro may have stopped, so without booting it. */
export async function askAgainAfterSleep<T>(
  connect: (attempt: Pick<WslOrcadConnectIntent, 'noBoot' | 'triedAgainAfter'>) => Promise<T>
): Promise<T> {
  try {
    return await connect({ triedAgainAfter: isSleptFailure })
  } catch (error) {
    if (!isSleptFailure(error)) {
      throw error
    }
    // A user act's scope would let its commands start the distro.
    return outsideWslUserAct(() => connect({ noBoot: true }))
  }
}

/** A failure that a sleep explains: it neither counts nor holds the bridge online. */
export function isSleptFailure(error: unknown): boolean {
  return sleptDuringWslHostSetUp(wslHostHangOf(error).hang)
}

function hangTimer(lateMs: number): WslHostHang['timer'] {
  if (lateMs < EXEC_SLEPT_LATE_MS) {
    return 'on_time'
  }
  if (lateMs < 60_000) {
    return '5_60s_late'
  }
  return lateMs < 600_000 ? '1_10m_late' : 'gte_10m_late'
}

function wslFailure(node: object): WslHostFailureReason | undefined {
  if (node instanceof WslDistroVersion1Error) {
    return 'distro_unsupported'
  }
  if (node instanceof WslDistroNotRegisteredError) {
    return 'distro_missing'
  }
  if (isWslStartFailure(node)) {
    return 'distro_start'
  }
  return node instanceof Error ? BY_NAME.get(node.name) : undefined
}
