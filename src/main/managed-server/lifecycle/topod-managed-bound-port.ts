// Preferred ports may belong to other runtimes; tunnel to the active slot's published bound port.
import {
  getRuntimeSshAccess,
  type KnownRuntimeEnvironment
} from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import { PRIMARY_RUNTIME_METADATA_FILE } from '../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import {
  TOPOD_LAUNCHER_FILENAME,
  TOPOD_SERVER_ENTRY_FILENAME
} from '../../../shared/remote-runtime/topod-distribution/topod-artifacts'
import { TOPOD_STANDALONE_POSIX_EXECUTABLE } from '../../../shared/remote-runtime/topod-distribution/topod-standalone-executable'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { TOPOD_LOCK_FILE_NAME } from '../../topod/instance-lock/topod-instance-lock'
import { isWindowsRemoteHost, joinRemotePath } from '../../ssh/remote-host/ssh-remote-platform'
import type { ServeReadiness } from '../../server/serve-readiness'
import { managedTopodInstallDir } from './topod-managed-runtime-context'
import { resolveTopodRemoteContext, type TopodRemoteContext } from '../install/topod-remote-context'
import {
  posixProcessAliveShellFunction,
  posixProcessArgsShellFunction
} from '../install/topod-remote-host-support'
import { posixSlotServerArgsMatchShellFunction } from '../install/topod-remote-pid-marker'
import { selectTopodSlotRuntimeCommand } from '../install/topod-remote-runtime'
import {
  parseTopodReadinessWaitOutput,
  readTopodReadinessNowCommand
} from '../install/topod-remote-readiness-wait'
import {
  execTopodRemote,
  type TopodRemoteExecTarget
} from '../install/topod-remote-runtime-control'
import { refreshManagedTopodSshAuthSock } from '../install/topod-ssh-auth-sock'
import {
  TOPOD_RUNTIME_METADATA_MAX_BYTES,
  parseEndpointPort,
  parseTopodRuntimeMetadataEndpoint,
  posixMetadataIncarnationCheckShell
} from '../install/topod-runtime-metadata-parse'
import type { TopodHostTarget, TopodHostTransport } from '../install/topod-host-transport'
import { parsePairingCode } from '../../../shared/remote-runtime/pairing/pairing'

export { parseEndpointPort, parseTopodRuntimeMetadataEndpoint }

export type TopodTunnelPortInput = {
  environment: KnownRuntimeEnvironment
  target: SshTarget
  connection: TopodHostTransport
}

export function topodBoundPort(readiness: Pick<ServeReadiness, 'boundEndpoint'>): number | null {
  return parseEndpointPort(readiness.boundEndpoint)
}

async function readLiveRuntimeMetadataPort(
  context: TopodRemoteContext,
  remoteInstallDir: string
): Promise<number | null> {
  if (isWindowsRemoteHost(context.host)) {
    return null
  }
  const metadataPath = quotePosixShell(
    joinRemotePath(context.host, context.userDataDir, PRIMARY_RUNTIME_METADATA_FILE)
  )
  const launcher = quotePosixShell(
    joinRemotePath(context.host, remoteInstallDir, TOPOD_LAUNCHER_FILENAME)
  )
  const server = quotePosixShell(
    joinRemotePath(context.host, remoteInstallDir, TOPOD_SERVER_ENTRY_FILENAME)
  )
  const standalone = quotePosixShell(
    joinRemotePath(context.host, remoteInstallDir, TOPOD_STANDALONE_POSIX_EXECUTABLE)
  )
  const lockPath = quotePosixShell(
    joinRemotePath(context.host, context.userDataDir, TOPOD_LOCK_FILE_NAME)
  )
  const statStampExpr =
    context.host.os === 'darwin'
      ? `stat -f "%m:%i" ${metadataPath} 2>/dev/null`
      : `stat -c "%Y:%i" ${metadataPath} 2>/dev/null`
  const incarnationCheck = posixMetadataIncarnationCheckShell(
    context.host,
    '"$topod_mpid"',
    lockPath
  )
  // Read, validate incarnation, and emit the exact same metadata snapshot in one command so a concurrent rewrite cannot split port and PID checks.
  const probe = [
    `[ -r ${metadataPath} ] || exit 0;`,
    `topod_st1=$(${statStampExpr}); [ -n "$topod_st1" ] || exit 0;`,
    `topod_raw=$(head -c ${TOPOD_RUNTIME_METADATA_MAX_BYTES + 1} ${metadataPath} 2>/dev/null) || exit 0;`,
    `topod_st2=$(${statStampExpr}); [ "$topod_st1" = "$topod_st2" ] || exit 0;`,
    'topod_mm=${topod_st1%%:*};',
    'topod_mpid=$(printf "%s\\n" "$topod_raw" | sed -n \'s/.*"pid"[[:space:]]*:[[:space:]]*\\([1-9][0-9]*\\).*/\\1/p\' | head -n 1);',
    'case "$topod_mpid" in "" | 0* | *[!0-9]* | ??????????*) exit 0 ;; esac;',
    posixProcessAliveShellFunction(),
    posixProcessArgsShellFunction(),
    `topod_runtime=$( { ${selectTopodSlotRuntimeCommand(context.host, remoteInstallDir, '')}; } >/dev/null 2>&1 && printf "%s" "$topod_runtime" ) || topod_runtime=;`,
    `topod_launcher=${launcher}; topod_server=${server}; topod_standalone=${standalone};`,
    posixSlotServerArgsMatchShellFunction(),
    'topod_alive "$topod_mpid" || exit 0;',
    'topod_ma=$(topod_args "$topod_mpid") && topod_matches_args "$topod_ma" || exit 0;',
    incarnationCheck,
    'printf "%s\\n%s\\n" "$topod_mpid" "$topod_raw"'
  ].join(' ')
  const output = await execTopodRemote({ conn: context.connection, host: context.host }, probe)
  const newline = output.indexOf('\n')
  if (newline === -1) {
    return null
  }
  const validatedPid = Number(output.slice(0, newline).trim())
  const candidate = parseTopodRuntimeMetadataEndpoint(output.slice(newline + 1))
  return candidate && candidate.pid === validatedPid ? candidate.port : null
}

async function readManagedTopodSlotReadiness(
  target: TopodRemoteExecTarget & { remoteInstallDir: string }
): Promise<ServeReadiness | null> {
  const parsed = parseTopodReadinessWaitOutput(
    target.host,
    await execTopodRemote(
      target,
      readTopodReadinessNowCommand(target.host, target.remoteInstallDir)
    )
  )
  return parsed.state === 'ready' ? parsed.readiness : null
}

export async function readActiveManagedTopodReadiness(input: {
  target: TopodHostTarget
  connection: TopodHostTransport
}): Promise<ServeReadiness | null> {
  const context = await resolveTopodRemoteContext(input.target, input.connection)
  const active = context.activationRecord.active
  if (!active) {
    return null
  }
  return readManagedTopodSlotReadiness({
    conn: context.connection,
    host: context.host,
    remoteHome: context.remoteHome,
    remoteInstallDir: managedTopodInstallDir(context, active)
  })
}

async function readActiveSlotBoundPort(
  input: TopodTunnelPortInput,
  options?: { refreshSshAuthSock?: boolean }
): Promise<number | null> {
  if (!input.environment.topodDeployment) {
    return null
  }
  const context = await resolveTopodRemoteContext(input.target, input.connection)
  if (options?.refreshSshAuthSock) {
    await refreshManagedTopodSshAuthSock(context)
  }
  const active = context.activationRecord.active
  if (!active) {
    return null
  }
  const remoteInstallDir = managedTopodInstallDir(context, active)
  // Prefer the active slot's live runtime metadata so a restarted server or stale readiness never pins an obsolete port.
  try {
    const livePort = await readLiveRuntimeMetadataPort(context, remoteInstallDir)
    if (livePort !== null) {
      return livePort
    }
  } catch {
    // Fall back to the slot readiness file when live metadata probing fails.
  }
  const readiness = await readManagedTopodSlotReadiness({
    conn: context.connection,
    host: context.host,
    remoteHome: context.remoteHome,
    remoteInstallDir
  })
  return readiness ? topodBoundPort(readiness) : null
}

export async function resolveManagedTopodTunnelPort(input: TopodTunnelPortInput): Promise<number> {
  const access = getRuntimeSshAccess(input.environment)
  if (!access) {
    throw new Error('Managed topod environment is missing its SSH tunnel dependency.')
  }
  try {
    return (await readActiveSlotBoundPort(input, { refreshSshAuthSock: true })) ?? access.remotePort
  } catch (error) {
    // Post-forward identity validation still detects a wrong server when falling back.
    console.warn(
      '[ssh] Could not read the managed Topo server port; trying the preferred one:',
      error
    )
    return access.remotePort
  }
}

/** Missing or unreadable published ports never justify moving an existing tunnel. */
export async function readManagedTopodPublishedPort(
  input: TopodTunnelPortInput
): Promise<number | null> {
  try {
    return await readActiveSlotBoundPort(input)
  } catch {
    return null
  }
}

/** The server key the active slot offers to new pairings; null when unpublished or unreadable. */
export async function readManagedTopodPublishedKey(
  input: TopodTunnelPortInput
): Promise<string | null> {
  if (!input.environment.topodDeployment) {
    return null
  }
  try {
    const readiness = await readActiveManagedTopodReadiness(input)
    return readiness?.pairing.available
      ? (parsePairingCode(readiness.pairing.url)?.publicKeyB64 ?? null)
      : null
  } catch {
    return null
  }
}
