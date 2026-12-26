import type { NodeRuntimeTarget } from '#shared/node-runtime/node-runtime-pin'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import type { RemoteInstallTransport } from '../install/remote-install-transport'

/** The macOS releases the Bun server was tested on, by chip. Every other one keeps its Node server. */
const TESTED_MACOS_MAJORS: Partial<Record<NodeRuntimeTarget, readonly number[]>> = {
  'darwin-arm64': [15, 26],
  'darwin-x64': [15]
}

/** Hosts where a Bun server and its Node partner can take over from each other. */
export const canPairBunServer = (host: Pick<RemoteHostPlatform, 'os'>): boolean =>
  host.os !== 'win32'

/** Asks the host each time: a Mac can be upgraded while its server is installed. */
export async function isHostTestedForBunServer(
  conn: RemoteInstallTransport,
  target: NodeRuntimeTarget,
  signal?: AbortSignal
): Promise<boolean> {
  if (!target.startsWith('darwin-')) {
    return true
  }
  const version = await execCommand(conn, '/usr/bin/sw_vers -productVersion', { signal })
  const major = /^(\d+)(?:\.\d+)*$/u.exec(version.trim())?.[1]
  return TESTED_MACOS_MAJORS[target]?.includes(Number(major)) ?? false
}
