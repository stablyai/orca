import { existsSync } from 'node:fs'
import { readVerifiedDaemonPid } from '../endpoint/identity/daemon-pid-identity'
import { inspectMacProcessCodeIdentity } from '../executable-host/macos/daemon-mac-code-identity'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'

// Unknown attribution must not trigger daemon replacement.
export type MacDaemonTccAttributionHealth = 'intact' | 'severed' | 'unknown'

/** Check the daemon's own live code image too: in-place updates recreate spawnerExecPath (#20007). */
export async function getMacDaemonTccAttributionHealth(
  runtimeDir: string,
  socketPath: string,
  tokenPath: string,
  protocolVersion = PROTOCOL_VERSION
): Promise<MacDaemonTccAttributionHealth> {
  if (process.platform !== 'darwin') {
    return 'unknown'
  }
  const parsedPid = await readVerifiedDaemonPid(
    runtimeDir,
    socketPath,
    tokenPath,
    protocolVersion
  )
  if (!parsedPid) {
    return 'unknown'
  }
  if (parsedPid.spawnerExecPath && !existsSync(parsedPid.spawnerExecPath)) {
    return 'severed'
  }
  // Do not cache completed results: a parked bundle can be unlinked mid-run.
  const { identity } = await inspectMacProcessCodeIdentity(parsedPid.pid)
  if (identity === 'unresolvable') {
    return 'severed'
  }
  if (identity === 'probe-failed') {
    return 'unknown'
  }
  return parsedPid.spawnerExecPath ? 'intact' : 'unknown'
}
