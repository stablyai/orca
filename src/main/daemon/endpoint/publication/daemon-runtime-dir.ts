import { join } from 'node:path'

/** The daemon runtime dir of a server serving this data root. */
export function daemonRuntimeDirFor(userDataPath: string): string {
  return join(userDataPath, 'daemon')
}

/** The dedicated provider-relay runtime dir nested under a profile's primary daemon runtime dir. */
export function relayRuntimeDirFor(primaryRuntimeDir: string): string {
  return join(primaryRuntimeDir, 'relay')
}
