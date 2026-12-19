// Preferred ports may belong to other runtimes; tunnel to the active slot's published bound port.
import {
  getRuntimeSshAccess,
  type KnownRuntimeEnvironment
} from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import { PRIMARY_RUNTIME_METADATA_FILE } from '../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import {
  ORCAD_LAUNCHER_FILENAME,
  ORCAD_SERVER_ENTRY_FILENAME
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { ORCAD_STANDALONE_POSIX_EXECUTABLE } from '../../../shared/remote-runtime/orcad-distribution/orcad-standalone-executable'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { ORCAD_LOCK_FILE_NAME } from '../../orcad/instance-lock/orcad-instance-lock'
import { isWindowsRemoteHost, joinRemotePath } from '../../ssh/remote-host/ssh-remote-platform'
import type { ServeReadiness } from '../../server/serve-readiness'
import { managedOrcadInstallDir } from './orcad-managed-runtime-context'
import { resolveOrcadRemoteContext, type OrcadRemoteContext } from '../install/orcad-remote-context'
import {
  posixProcessAliveShellFunction,
  posixProcessArgsShellFunction
} from '../install/orcad-remote-host-support'
import { posixSlotServerArgsMatchShellFunction } from '../install/orcad-remote-pid-marker'
import { selectOrcadSlotRuntimeCommand } from '../install/orcad-remote-runtime'
import {
  parseOrcadReadinessWaitOutput,
  readOrcadReadinessNowCommand
} from '../install/orcad-remote-readiness-wait'
import {
  execOrcadRemote,
  type OrcadRemoteExecTarget
} from '../install/orcad-remote-runtime-control'
import { refreshManagedOrcadSshAuthSock } from '../install/orcad-ssh-auth-sock'
import {
  ORCAD_RUNTIME_METADATA_MAX_BYTES,
  parseEndpointPort,
  parseOrcadRuntimeMetadataEndpoint,
  posixMetadataIncarnationCheckShell
} from '../install/orcad-runtime-metadata-parse'
import type { OrcadHostTarget, OrcadHostTransport } from '../install/orcad-host-transport'
import { parsePairingCode } from '../../../shared/remote-runtime/pairing/pairing'

export { parseEndpointPort, parseOrcadRuntimeMetadataEndpoint }

export type OrcadTunnelPortInput = {
  environment: KnownRuntimeEnvironment
  target: SshTarget
  connection: OrcadHostTransport
}

export function orcadBoundPort(readiness: Pick<ServeReadiness, 'boundEndpoint'>): number | null {
  return parseEndpointPort(readiness.boundEndpoint)
}

async function readLiveRuntimeMetadataPort(
  context: OrcadRemoteContext,
  remoteInstallDir: string
): Promise<number | null> {
  if (isWindowsRemoteHost(context.host)) {
    return null
  }
  const metadataPath = quotePosixShell(
    joinRemotePath(context.host, context.userDataDir, PRIMARY_RUNTIME_METADATA_FILE)
  )
  const launcher = quotePosixShell(
    joinRemotePath(context.host, remoteInstallDir, ORCAD_LAUNCHER_FILENAME)
  )
  const server = quotePosixShell(
    joinRemotePath(context.host, remoteInstallDir, ORCAD_SERVER_ENTRY_FILENAME)
  )
  const standalone = quotePosixShell(
    joinRemotePath(context.host, remoteInstallDir, ORCAD_STANDALONE_POSIX_EXECUTABLE)
  )
  const lockPath = quotePosixShell(
    joinRemotePath(context.host, context.userDataDir, ORCAD_LOCK_FILE_NAME)
  )
  const statStampExpr =
    context.host.os === 'darwin'
      ? `stat -f "%m:%i" ${metadataPath} 2>/dev/null`
      : `stat -c "%Y:%i" ${metadataPath} 2>/dev/null`
  const incarnationCheck = posixMetadataIncarnationCheckShell(
    context.host,
    '"$orcad_mpid"',
    lockPath
  )
  // Read, validate incarnation, and emit the exact same metadata snapshot in one command so a concurrent rewrite cannot split port and PID checks.
  const probe = [
    `[ -r ${metadataPath} ] || exit 0;`,
    `orcad_st1=$(${statStampExpr}); [ -n "$orcad_st1" ] || exit 0;`,
    `orcad_raw=$(head -c ${ORCAD_RUNTIME_METADATA_MAX_BYTES + 1} ${metadataPath} 2>/dev/null) || exit 0;`,
    `orcad_st2=$(${statStampExpr}); [ "$orcad_st1" = "$orcad_st2" ] || exit 0;`,
    'orcad_mm=${orcad_st1%%:*};',
    'orcad_mpid=$(printf "%s\\n" "$orcad_raw" | sed -n \'s/.*"pid"[[:space:]]*:[[:space:]]*\\([1-9][0-9]*\\).*/\\1/p\' | head -n 1);',
    'case "$orcad_mpid" in "" | 0* | *[!0-9]* | ??????????*) exit 0 ;; esac;',
    posixProcessAliveShellFunction(),
    posixProcessArgsShellFunction(),
    `orcad_runtime=$( { ${selectOrcadSlotRuntimeCommand(context.host, remoteInstallDir, '')}; } >/dev/null 2>&1 && printf "%s" "$orcad_runtime" ) || orcad_runtime=;`,
    `orcad_launcher=${launcher}; orcad_server=${server}; orcad_standalone=${standalone};`,
    posixSlotServerArgsMatchShellFunction(),
    'orcad_alive "$orcad_mpid" || exit 0;',
    'orcad_ma=$(orcad_args "$orcad_mpid") && orcad_matches_args "$orcad_ma" || exit 0;',
    incarnationCheck,
    'printf "%s\\n%s\\n" "$orcad_mpid" "$orcad_raw"'
  ].join(' ')
  const output = await execOrcadRemote({ conn: context.connection, host: context.host }, probe)
  const newline = output.indexOf('\n')
  if (newline === -1) {
    return null
  }
  const validatedPid = Number(output.slice(0, newline).trim())
  const candidate = parseOrcadRuntimeMetadataEndpoint(output.slice(newline + 1))
  return candidate && candidate.pid === validatedPid ? candidate.port : null
}

async function readManagedOrcadSlotReadiness(
  target: OrcadRemoteExecTarget & { remoteInstallDir: string }
): Promise<ServeReadiness | null> {
  const parsed = parseOrcadReadinessWaitOutput(
    target.host,
    await execOrcadRemote(
      target,
      readOrcadReadinessNowCommand(target.host, target.remoteInstallDir)
    )
  )
  return parsed.state === 'ready' ? parsed.readiness : null
}

export async function readActiveManagedOrcadReadiness(input: {
  target: OrcadHostTarget
  connection: OrcadHostTransport
}): Promise<ServeReadiness | null> {
  const context = await resolveOrcadRemoteContext(input.target, input.connection)
  const active = context.activationRecord.active
  if (!active) {
    return null
  }
  return readManagedOrcadSlotReadiness({
    conn: context.connection,
    host: context.host,
    remoteHome: context.remoteHome,
    remoteInstallDir: managedOrcadInstallDir(context, active)
  })
}

async function readActiveSlotBoundPort(
  input: OrcadTunnelPortInput,
  options?: { refreshSshAuthSock?: boolean }
): Promise<number | null> {
  if (!input.environment.orcadDeployment) {
    return null
  }
  const context = await resolveOrcadRemoteContext(input.target, input.connection)
  if (options?.refreshSshAuthSock) {
    await refreshManagedOrcadSshAuthSock(context)
  }
  const active = context.activationRecord.active
  if (!active) {
    return null
  }
  const remoteInstallDir = managedOrcadInstallDir(context, active)
  // Prefer the active slot's live runtime metadata so a restarted server or stale readiness never pins an obsolete port.
  try {
    const livePort = await readLiveRuntimeMetadataPort(context, remoteInstallDir)
    if (livePort !== null) {
      return livePort
    }
  } catch {
    // Fall back to the slot readiness file when live metadata probing fails.
  }
  const readiness = await readManagedOrcadSlotReadiness({
    conn: context.connection,
    host: context.host,
    remoteHome: context.remoteHome,
    remoteInstallDir
  })
  return readiness ? orcadBoundPort(readiness) : null
}

export async function resolveManagedOrcadTunnelPort(input: OrcadTunnelPortInput): Promise<number> {
  const access = getRuntimeSshAccess(input.environment)
  if (!access) {
    throw new Error('Managed orcad environment is missing its SSH tunnel dependency.')
  }
  try {
    return (await readActiveSlotBoundPort(input, { refreshSshAuthSock: true })) ?? access.remotePort
  } catch (error) {
    // Post-forward identity validation still detects a wrong server when falling back.
    console.warn(
      '[ssh] Could not read the managed Quibo server port; trying the preferred one:',
      error
    )
    return access.remotePort
  }
}

/** Missing or unreadable published ports never justify moving an existing tunnel. */
export async function readManagedOrcadPublishedPort(
  input: OrcadTunnelPortInput
): Promise<number | null> {
  try {
    return await readActiveSlotBoundPort(input)
  } catch {
    return null
  }
}

/** The server key the active slot offers to new pairings; null when unpublished or unreadable. */
export async function readManagedOrcadPublishedKey(
  input: OrcadTunnelPortInput
): Promise<string | null> {
  if (!input.environment.orcadDeployment) {
    return null
  }
  try {
    const readiness = await readActiveManagedOrcadReadiness(input)
    return readiness?.pairing.available
      ? (parsePairingCode(readiness.pairing.url)?.publicKeyB64 ?? null)
      : null
  } catch {
    return null
  }
}
