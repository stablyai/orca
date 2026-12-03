import { detectRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform-detection'
import {
  isWindowsRemoteHost,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'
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
    '.local/share/orca',
    '.local/share/Orca',
    'Library/Application Support/orca',
    'Library/Application Support/Orca'
  ]
  // A hand-started server keeps its data under the data home, a desktop under the config home.
  const moved = ['XDG_CONFIG_HOME', 'XDG_DATA_HOME'].flatMap((name) =>
    ['orca', 'Orca'].map((folder) => `"\${${name}:-$h/.orca}/${folder}"`)
  )
  return [
    'h=${HOME:-}; [ -n "$h" ] && [ -d "$h" ] || { echo orca-trace:unknown; exit 0; };',
    `for d in ${folders.map((folder) => `"$h/${folder}"`).join(' ')} ${moved.join(' ')}; do`,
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
 * earlier Orca's. Any failure, and every Windows host, answers not clean. The platform it had to
 * detect is returned so the deploy does not detect it again.
 */
export async function isHostFreeOfOrca(
  conn: OrcadHostTransport,
  signal?: AbortSignal
): Promise<{ clean: boolean; host: RemoteHostPlatform | undefined }> {
  let host: RemoteHostPlatform | undefined
  try {
    host = (await detectRemoteHostPlatform(conn, { signal })) ?? undefined
    if (!host || isWindowsRemoteHost(host)) {
      return { clean: false, host }
    }
    const clean = isCleanOrcaHostTraceAnswer(
      await execOrcadRemote({ conn, host, signal }, orcaHostTraceProbeCommand())
    )
    console.log(`[agent-hooks] checked the SSH host before setup: new to Orca = ${clean}`)
    return { clean, host }
  } catch (error) {
    console.warn('[agent-hooks] could not check the SSH host before setup:', error)
    return { clean: false, host }
  }
}
