import { detectRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform-detection'
import { isWindowsRemoteHost } from '../../ssh/remote-host/ssh-remote-platform'
import { execOrcadRemote } from '../install/orcad-remote-runtime-control'
import type { OrcadHostTransport } from '../install/orcad-host-transport'
import { RELAY_REMOTE_DIR } from '../install/remote-install-root'

const ABSENT = 'orca-trace:absent'

/**
 * Read-only: does this account hold any folder an Orca server, relay or desktop app would have made?
 * A folder that exists is a trace, even when empty.
 */
export function orcaHostTraceProbeCommand(): string {
  const folders = [
    '.orca',
    RELAY_REMOTE_DIR,
    '.config/orca',
    '.config/Orca',
    'Library/Application Support/orca',
    'Library/Application Support/Orca'
  ]
  return [
    'h=${HOME:-}; [ -n "$h" ] && [ -d "$h" ] || { echo orca-trace:unknown; exit 0; };',
    `for d in ${folders.map((folder) => `"$h/${folder}"`).join(' ')} "\${XDG_CONFIG_HOME:-$h/.config}/orca" "\${XDG_CONFIG_HOME:-$h/.config}/Orca"; do`,
    'if [ -e "$d" ] || [ -L "$d" ]; then echo orca-trace:present; exit 0; fi; done;',
    `echo ${ABSENT}`
  ].join(' ')
}

/** Only the exact clean answer counts; anything else leaves the host on automatic hook setup. */
export function isCleanOrcaHostTraceAnswer(output: string): boolean {
  return output.trim() === ABSENT
}

/**
 * Must run before this deploy writes anything on the host: afterwards its own files look like an
 * earlier Orca's. Any failure, and every Windows host, answers false.
 */
export async function isHostFreeOfOrca(
  conn: OrcadHostTransport,
  signal?: AbortSignal
): Promise<boolean> {
  try {
    const host = await detectRemoteHostPlatform(conn, { signal })
    if (!host || isWindowsRemoteHost(host)) {
      return false
    }
    const clean = isCleanOrcaHostTraceAnswer(
      await execOrcadRemote({ conn, host, signal }, orcaHostTraceProbeCommand())
    )
    console.log(`[agent-hooks] checked the SSH host before setup: new to Orca = ${clean}`)
    return clean
  } catch (error) {
    console.warn('[agent-hooks] could not check the SSH host before setup:', error)
    return false
  }
}
