/** Carry classified codes only; telemetry maps them to enums without host names, paths or messages. */
import type {
  OrcadManagedConversionResult,
  OrcadManagedDeployResult
} from '../../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { HostServerOnConnectResult } from './ssh-host-server-on-connect'
import { classifyOrcadHostUnavailable } from '../../orcad/diagnostics/orcad-host-unavailable'
import { SSH_HOST_SERVER_FAILURE_VALUES } from '../../../shared/telemetry/schemas/telemetry-ssh-host-server-event-schemas'
import { isSshSessionStartFailure } from '../connection/ssh-session-start-failure'
import { isSshSessionLimitError } from '../connection/ssh-session-limit-error'
import { isSftpSessionClosedError } from '../file-transfer/ssh-file-transfer-abort'
import {
  isSshCommandExitError,
  isSshExecTimeout,
  isUnconfirmedSshCommandTermination
} from '../remote-exec/remote-exec-command'
import { readWindowsPreparationStep } from '../../managed-server/install/orcad-remote-windows-node'

import { ReleaseMismatchError } from '../../node-runtime/runtime-archive-download'
import {
  readEarlySshHostPlatform,
  sshFailureChain
} from '../../managed-server/install/orcad-remote-context'
import type { RemoteHostPlatform } from '../remote-host/ssh-remote-platform'

export type HostServerConnectEvent =
  | {
      kind: 'decided'
      outcome: 'managed' | 'deployed' | 'converted' | 'relay'
      reason: string
      refusal: string | null
      recorded: boolean
      durationMs: number
    }
  | { kind: 'conversion'; phase: 'started' }
  | { kind: 'conversion'; phase: 'committed'; durationMs: number }
  | {
      kind: 'conversion'
      phase: 'failed'
      failure: 'deferred' | 'refused' | 'error'
      earlyHost?: RemoteHostPlatform
      code: string | null
      durationMs: number
    }
  | {
      kind: 'deploy_failed'
      context: 'deploy' | 'conversion'
      failure: 'deferred' | 'error'
      earlyHost?: RemoteHostPlatform
      code: string | null
      durationMs: number
    }

export type HostServerUpdateReason =
  | 'connected'
  | 'updated'
  | 'update_deferred'
  | 'update_failed'
  | 'update_host_newer'
  | 'update_rolled_back'
  | 'update_check_failed'

export type HostServerDecisionTrace = {
  startedAt: number
  path: 'existing' | 'deploy' | 'convert' | null
  update: HostServerUpdateReason | null
  conversionStartedAt: number | null
  recorded: boolean
  refusal: string | null
}

export function startHostServerDecisionTrace(now = Date.now()): HostServerDecisionTrace {
  return {
    startedAt: now,
    path: null,
    update: null,
    conversionStartedAt: null,
    recorded: false,
    refusal: null
  }
}

export function decidedEvent(
  result: HostServerOnConnectResult | null,
  trace: HostServerDecisionTrace,
  now = Date.now()
): HostServerConnectEvent {
  const base = { refusal: null, recorded: trace.recorded, durationMs: now - trace.startedAt }
  if (!result) {
    return { kind: 'decided', outcome: 'relay', reason: 'failed', ...base }
  }
  if (result.route === 'managed') {
    if (trace.path === 'deploy') {
      return { kind: 'decided', outcome: 'deployed', reason: 'deployed', ...base }
    }
    if (trace.path === 'convert') {
      return { kind: 'decided', outcome: 'converted', reason: 'converted', ...base }
    }
    return { kind: 'decided', outcome: 'managed', reason: trace.update ?? 'connected', ...base }
  }
  if (result.reason === 'orcad_unavailable') {
    // Why the detail: for this reason it is always a classified code, never a message.
    return { kind: 'decided', outcome: 'relay', reason: result.detail ?? 'other', ...base }
  }
  return {
    kind: 'decided',
    outcome: 'relay',
    reason: result.reason,
    ...base,
    refusal: result.reason === 'refused' ? trace.refusal : null
  }
}

const KNOWN_CODES: ReadonlySet<string> = new Set(
  SSH_HOST_SERVER_FAILURE_VALUES.filter((c) => !c.endsWith('_unclassified') && c !== 'other')
)
const TOKEN_MAP = new Map<string, string>(
  'permission_denied:EACCES,EPERM disk_full:ENOSPC,RemoteInstallOutOfSpaceError file_missing:ENOENT timeout:ETIMEDOUT cancelled:AbortError contact_lost:SshChannelOpenTimeoutError windows_launch_failed:OrcadWindowsLaunchFailedError launch_blocked:OrcadLaunchBlockedError tunnel_failed:PortForwardTornDownError readiness_failed:OrcadLaunchReadinessError,OrcadActiveReadinessError node_download_blocked:DesktopDownloadUnreachableError,NodeRuntimeUnreachableError install_lock_failed:RemoteInstallLockBusyError,OrcadInstallTakenOverError,OrcadInstallHolderLostError,OrcadFenceLostError pairing_failed:OrcadManagedIdentityError,OrcadManagedPairingRejectedError,OrcadManagedPairingRepairFailedError'
    .split(' ')
    .flatMap((g) => {
      const [code, names] = g.split(':')
      return names.split(',').map((n) => [n, code] as const)
    })
)

export function hostServerFailureCode(
  error: unknown,
  chain = sshFailureChain(error)
): string | null {
  try {
    for (const node of chain) {
      if (isSshExecTimeout(node)) {
        return 'ssh_exec_timeout'
      }
      const raw = 'code' in node && typeof node.code === 'string' ? node.code : null
      const norm = raw?.replace(/^orcad_/u, '')
      if (norm && KNOWN_CODES.has(norm)) {
        return norm
      }
      if (node instanceof ReleaseMismatchError) {
        return 'node_download_blocked'
      }
      const unavailable = classifyOrcadHostUnavailable(node)
      const lost = isSftpSessionClosedError(node) || isUnconfirmedSshCommandTermination(node)
      const hit =
        (raw && TOKEN_MAP.get(raw)) ||
        (typeof unavailable === 'string' && unavailable) ||
        // The outer loop already walks causes. Check only this node.
        (isSshSessionStartFailure(node, Infinity) && 'ssh_session_start') ||
        (node instanceof Error &&
          typeof node.message === 'string' &&
          isSshSessionLimitError(node) &&
          'ssh_session_limit') ||
        (node instanceof Error && TOKEN_MAP.get(node.name)) ||
        (lost && 'contact_lost')
      if (hit) {
        return hit
      }
    }
    const prep = chain.map(readWindowsPreparationStep).find(Boolean)
    return prep ?? (chain.some(isSshCommandExitError) ? 'remote_command_failed' : null)
  } catch {
    return null
  }
}

export type HostServerReport = (target: SshTarget, event: HostServerConnectEvent) => void

export function reportHostServerEvent(
  report: HostServerReport,
  target: SshTarget,
  event: HostServerConnectEvent
): void {
  try {
    report(target, event)
  } catch {
    // Telemetry never costs a connect.
  }
}

function sinceMs(startedAt: number | null): number {
  return startedAt === null ? 0 : Date.now() - startedAt
}

export function reportHostServerSetupError(
  report: HostServerReport,
  target: SshTarget,
  trace: HostServerDecisionTrace,
  error: unknown
): void {
  const chain = sshFailureChain(error)
  const code = hostServerFailureCode(error, chain)
  const earlyHost = readEarlySshHostPlatform(error, chain)
  if (trace.path === 'deploy') {
    reportHostServerEvent(report, target, {
      kind: 'deploy_failed',
      context: 'deploy',
      failure: 'error',
      ...(earlyHost && { earlyHost }),
      code,
      durationMs: sinceMs(trace.startedAt)
    })
  } else if (trace.path === 'convert') {
    reportHostServerEvent(report, target, {
      kind: 'conversion',
      phase: 'failed',
      failure: 'error',
      ...(earlyHost && { earlyHost }),
      code,
      durationMs: sinceMs(trace.conversionStartedAt)
    })
  }
}

export function reportHostServerDeploy(
  report: HostServerReport,
  target: SshTarget,
  trace: HostServerDecisionTrace,
  result: OrcadManagedDeployResult
): void {
  if (result.outcome === 'deferred') {
    reportHostServerEvent(report, target, {
      kind: 'deploy_failed',
      context: 'deploy',
      failure: 'deferred',
      code: result.code,
      durationMs: sinceMs(trace.startedAt)
    })
  }
}

export function reportHostServerConversion(
  report: HostServerReport,
  target: SshTarget,
  trace: HostServerDecisionTrace,
  result: OrcadManagedConversionResult
): void {
  const durationMs = sinceMs(trace.conversionStartedAt)
  if (result.outcome === 'converted') {
    reportHostServerEvent(report, target, { kind: 'conversion', phase: 'committed', durationMs })
    return
  }
  const failure = result.outcome === 'deferred' ? 'deferred' : 'refused'
  const code = result.code
  reportHostServerEvent(report, target, {
    kind: 'conversion',
    phase: 'failed',
    failure,
    code,
    durationMs
  })
  if (failure === 'deferred') {
    reportHostServerEvent(report, target, {
      kind: 'deploy_failed',
      context: 'conversion',
      failure,
      code,
      durationMs
    })
  }
}
