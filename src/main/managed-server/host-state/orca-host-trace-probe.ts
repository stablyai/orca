import { detectRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform-detection'
import {
  isWindowsRemoteHost,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'
import { execOrcadRemote } from '../install/orcad-remote-runtime-control'
import type { OrcadHostTransport } from '../install/orcad-host-transport'
import {
  ORCA_FOLDER_NAMES,
  ORCA_FOLDER_PARENTS
} from '../../../shared/agent-hook-listener/configuration/orca-root-trace-read'
import { RELAY_REMOTE_DIR } from '../install/remote-install-root'

const ABSENT = 'orca-trace:absent'

/**
 * Read-only: does this account hold any folder an Orca server, relay or desktop app would have made?
 * A folder that exists is a trace, even when empty.
 */
export function orcaHostTraceProbeCommand(): string {
  const names = ORCA_FOLDER_NAMES
  const parents = ORCA_FOLDER_PARENTS
  const fixed = [
    '.orca',
    RELAY_REMOTE_DIR,
    ...parents.flatMap((parent) => names.map((name) => `${parent}/${name}`))
  ]
  // A folder the check cannot look inside proves nothing, so it answers unknown, never clean.
  const unknown = '{ echo orca-trace:unknown; exit 0; }'
  return [
    `h=\${HOME:-}; [ -n "$h" ] && [ -d "$h" ] && [ -x "$h" ] && [ -r "$h" ] || ${unknown};`,
    // Outermost first: a locked ~/.local hides ~/.local/share from every later test.
    `for p in ${['.local', 'Library', ...parents].map((parent) => `"$h/${parent}"`).join(' ')}; do`,
    `if [ -e "$p" ] && ! [ -x "$p" ]; then ${unknown}; fi; done;`,
    // A hand-started server keeps its data under the data home, a desktop under the config home.
    'for x in "${XDG_CONFIG_HOME:-}" "${XDG_DATA_HOME:-}"; do [ -z "$x" ] && continue;',
    `[ -d "$x" ] && [ -x "$x" ] || ${unknown};`,
    `for n in ${names.join(' ')}; do`,
    'if [ -e "$x/$n" ] || [ -L "$x/$n" ]; then echo orca-trace:present; exit 0; fi; done; done;',
    `for d in ${fixed.map((folder) => `"$h/${folder}"`).join(' ')}; do`,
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
 * earlier Orca's. Every Windows host and any failed check answer not clean. The detected platform
 * is returned (null when unsupported) so the deploy never detects it twice; a detection that throws
 * fails the deploy exactly as its own detection would.
 */
export async function isHostFreeOfOrca(
  conn: OrcadHostTransport,
  signal?: AbortSignal
): Promise<{ clean: boolean; host: RemoteHostPlatform | null }> {
  const host = await detectRemoteHostPlatform(conn, { signal })
  if (!host || isWindowsRemoteHost(host)) {
    return { clean: false, host }
  }
  try {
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
