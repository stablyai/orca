import { readFile } from 'node:fs/promises'
import { isBunCompiledExecutable } from '#shared/runtime/bun-compiled-executable'
import { macLaunchdDaemonRuntime } from '../executable-host/macos/macos-stable-daemon-launch'
import { resolveDetachedRustPtyHostEndpoint } from '../../pty/rust-pty-host/rust-pty-host-endpoint'
import { parseDaemonPidFile } from '../endpoint/identity/daemon-pid-file-parse'
import { readProcessCommandLine } from '../endpoint/identity/daemon-process-inspection'
import type { ListSessionsResult } from '../protocol/daemon-rpc-contract'
import { DaemonClient } from '../transport/client/daemon-client'
import {
  canLaunchTerminalDaemonOnBun,
  resolveDaemonBunAotRuntimePath
} from './daemon-aot-runtime-relocation'
import type { DaemonRuntime } from '../protocol/daemon-hello-protocol'
import type { DaemonLaunchPolicy } from './daemon-spawner-types'

/** The runtime a desktop launch would pick now, so a setting or policy change reaches a running daemon. */
export async function wantedDaemonRuntime(
  policy: Pick<DaemonLaunchPolicy, 'macosLoginSessionWatch'>,
  entryPath: string
): Promise<DaemonRuntime | null> {
  if (isBunCompiledExecutable()) {
    return null
  }
  return (
    (await macLaunchdDaemonRuntime(policy)) ??
    (resolveDaemonBunAotRuntimePath(entryPath) ? 'bun' : 'node')
  )
}

/** True when the running daemon is on the other runtime and replacing it costs its terminals nothing. */
export async function mayChangeDaemonRuntime(
  running: {
    runtimeDir: string
    socketPath: string
    tokenPath: string
    runtime: DaemonRuntime | undefined
  },
  wantedRuntime: (() => Promise<DaemonRuntime | null>) | undefined
): Promise<boolean> {
  const { runtimeDir, socketPath, tokenPath, runtime } = running
  // Daemons that predate the report come from another app version, which already replaces them.
  const wanted = runtime ? await wantedRuntime?.() : null
  if (
    !wanted ||
    wanted === runtime ||
    (wanted === 'bun' && !(await canLaunchTerminalDaemonOnBun()))
  ) {
    return false
  }
  if (await runtimeChangeKeepsLocalNetwork(runtimeDir, { socketPath, tokenPath })) {
    return true
  }
  console.warn(
    `[daemon] Staying on ${runtime} until no terminals are open or Orca updates: switching would cost them Local Network access`
  )
  return false
}

/** `orca-terminal-host` restarts itself with this once macOS holds it responsible for its terminals. */
const HOST_IS_RESPONSIBLE_ARG = '--responsible-for-terminals'
const LIST_TIMEOUT_MS = 3_000

/**
 * On macOS a terminal loses Local Network access when the daemon that started its host exits, unless the
 * host answers for itself (#63342). A changed setting alone must not cost open terminals that.
 */
async function runtimeChangeKeepsLocalNetwork(
  runtimeDir: string,
  endpoint: { socketPath: string; tokenPath: string; protocolVersion?: number }
): Promise<boolean> {
  if (process.platform !== 'darwin' || (await hasNoTerminals(endpoint))) {
    return true
  }
  // Only the host version this daemon uses: an older daemon's own host is not affected.
  const { pidPath } = resolveDetachedRustPtyHostEndpoint(runtimeDir)
  const host = parseDaemonPidFile(await readFile(pidPath, 'utf8').catch(() => ''))
  const command = host && (await readProcessCommandLine(host.pid, 'darwin').catch(() => undefined))
  return command?.includes(HOST_IS_RESPONSIBLE_ARG) === true
}

/** Chats do not count: they stay with their own daemon. Unanswered means terminals may be open. */
async function hasNoTerminals(
  endpoint: ConstructorParameters<typeof DaemonClient>[0]
): Promise<boolean> {
  const client = new DaemonClient(endpoint)
  try {
    await client.ensureConnectedWithin(LIST_TIMEOUT_MS)
    const { sessions } = await client.request<ListSessionsResult>(
      'listSessions',
      undefined,
      LIST_TIMEOUT_MS
    )
    return !sessions.some((session) => session.isAlive)
  } catch {
    return false
  } finally {
    client.disconnect()
  }
}
