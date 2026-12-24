/** A mux forward remains on its master after the client exits; only the master can release it. */
import { runProcess } from '@orca/process-host'
import { buildSshArgs, type SystemSshBuildArgsOptions } from '../system-ssh-args'
import { findSystemSshAsync } from '../system-ssh-binary'
import type { SshTarget } from '../../../../shared/remote-runtime/ssh/ssh-types'

const SYSTEM_SSH_MUXED_FORWARD_CANCEL_TIMEOUT_MS = 5_000
const CONTROL_PATH_SCOPE_PROBE_HOST = 'orca-controlpath-probe.invalid'
const CONTROL_PATH_SCOPE_PROBE_USER = 'orca-controlpath-probe-user'
const CONTROL_PATH_SCOPE_PROBE_USER_ALT = 'orca-controlpath-probe-user-2'

/** Query the socket used by this target's commands. */
export function buildControlPathQueryArgs(
  target: SshTarget,
  options?: SystemSshBuildArgsOptions
): string[] {
  return ['-G', ...buildSshArgs(target, options)]
}

export function buildControlPathScopeProbeArgs(
  target: SshTarget,
  queryArgs: readonly string[],
  dimension: 'host' | 'port' | 'user',
  probeValue: string,
  options?: SystemSshBuildArgsOptions
): string[] {
  if (dimension === 'host') {
    return ['-G', '-o', `HostName=${probeValue}`, ...queryArgs.slice(1)]
  }
  const probeOptions: SystemSshBuildArgsOptions = { ...options, suppressOrcaControlMaster: true }
  if (dimension === 'port') {
    const port = Number.parseInt(probeValue, 10)
    const portArgs = buildControlPathQueryArgs(
      { ...target, port: Number.isInteger(port) ? port : target.port },
      probeOptions
    )
    return ['-G', '-o', `Port=${probeValue}`, ...portArgs.slice(1)]
  }
  const userTarget = target.configHost ? target : { ...target, username: probeValue }
  const userArgs = buildControlPathQueryArgs(userTarget, probeOptions)
  return ['-G', '-o', `User=${probeValue}`, ...userArgs.slice(1)]
}

export function parseControlPath(stdout: string): string | null {
  const path = /^controlpath (.+)$/im.exec(stdout)?.[1]?.trim()
  return path && path.toLowerCase() !== 'none' ? path : null
}

/** Prove ControlPath is bound to this host+port+user rather than a shared literal or partial-token socket. */
export async function isControlPathEndpointScoped(
  sshPath: string,
  target: SshTarget,
  queryArgs: readonly string[],
  queryStdout: string,
  controlPath: string,
  options?: SystemSshBuildArgsOptions
): Promise<boolean> {
  const orcaControlPath =
    queryArgs.find((arg) => arg.startsWith('ControlPath='))?.slice('ControlPath='.length) ?? null
  if (orcaControlPath !== null && controlPath === orcaControlPath) {
    return true
  }
  const currentPort = /^port (\d+)$/im.exec(queryStdout)?.[1]
  const probePort = currentPort === '65535' ? '65534' : '65535'
  const currentUser = /^user (.+)$/im.exec(queryStdout)?.[1]?.trim()
  const probeUser =
    currentUser === CONTROL_PATH_SCOPE_PROBE_USER
      ? CONTROL_PATH_SCOPE_PROBE_USER_ALT
      : CONTROL_PATH_SCOPE_PROBE_USER
  const probeSpecs: readonly ['host' | 'port' | 'user', string][] = [
    ['host', CONTROL_PATH_SCOPE_PROBE_HOST],
    ['port', probePort],
    ['user', probeUser]
  ]
  const probes = await Promise.all(
    probeSpecs.map(([dimension, value]) =>
      runSsh(sshPath, buildControlPathScopeProbeArgs(target, queryArgs, dimension, value, options))
    )
  )
  return probes.every((probe) => {
    const probePath =
      probe && !probe.timedOut && probe.code === 0 ? parseControlPath(probe.stdout) : null
    return probePath !== null && probePath !== controlPath
  })
}

/** Bracket bare IPv6 remote hosts so OpenSSH parses host:port unambiguously. */
export function formatSshForwardSpec(
  localPort: number,
  remoteHost: string,
  remotePort: number
): string {
  const host =
    remoteHost.includes(':') && !remoteHost.startsWith('[') ? `[${remoteHost}]` : remoteHost
  return `127.0.0.1:${localPort}:${host}:${remotePort}`
}

/** Read no config: -O cancel also cancels its configured forwards, which may belong to the user. */
export function buildMuxedLocalForwardCancelArgs(
  controlPath: string,
  localPort: number,
  remoteHost: string,
  remotePort: number
): string[] {
  return [
    '-F',
    '/dev/null',
    // Why -S, not -o: an -o value is split on spaces. Doubled: ssh expands `%` tokens in it again.
    '-S',
    controlPath.replaceAll('%', '%%'),
    '-O',
    'cancel',
    '-L',
    formatSshForwardSpec(localPort, remoteHost, remotePort),
    '--',
    'orca-muxed-forward-cancel'
  ]
}

/** A refused `-O cancel` still exits 0, reporting `master cancel forward request failed`. */
function refusedMuxedForwardCancel(stderr: string): boolean {
  return stderr.includes('request failed')
}

async function runSsh(sshPath: string, args: string[]) {
  return runProcess({
    program: sshPath,
    args,
    timeoutMs: SYSTEM_SSH_MUXED_FORWARD_CANCEL_TIMEOUT_MS
  }).catch(() => null)
}

/** True only when the target master releases the exact forward specification. */
export async function cancelMuxedLocalForward(
  target: SshTarget,
  localPort: number,
  remoteHost: string,
  remotePort: number,
  options?: SystemSshBuildArgsOptions
): Promise<boolean> {
  // Why: Win32-OpenSSH has no multiplexing, so no master there can hold the port.
  const sshPath = process.platform === 'win32' ? null : (options?.sshPath ?? (await findSystemSshAsync()))
  if (!sshPath) {
    return false
  }
  const queryArgs = buildControlPathQueryArgs(target, options)
  const query = await runSsh(sshPath, queryArgs)
  if (!query || query.timedOut || query.code !== 0) {
    return false
  }
  const controlPath = parseControlPath(query.stdout)
  if (!controlPath) {
    return false
  }
  if (
    !(await isControlPathEndpointScoped(
      sshPath,
      target,
      queryArgs,
      query.stdout,
      controlPath,
      options
    ))
  ) {
    return false
  }
  const result = await runSsh(
    sshPath,
    buildMuxedLocalForwardCancelArgs(controlPath, localPort, remoteHost, remotePort)
  )
  if (!result || result.timedOut || result.code !== 0 || refusedMuxedForwardCancel(result.stderr)) {
    return false
  }
  console.warn(
    `[ssh] Cancelled a forward a previous Orca left on 127.0.0.1:${localPort}, held by its ControlMaster`
  )
  return true
}
