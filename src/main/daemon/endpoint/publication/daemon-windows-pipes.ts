import { readdir } from 'node:fs/promises'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'

// Refresh on every discovery. A daemon can start without leaving any runtime files.
export async function listDaemonPipeVersions(runtimeDir: string): Promise<Set<number> | null> {
  try {
    const versions = new Set<number>()
    for (const name of await readdir('\\\\.\\pipe\\')) {
      const match = /^orca-terminal-host-v(\d+)-/i.exec(name)
      if (!match) {
        continue
      }
      const version = Number(match[1])
      if (getDaemonSocketPath(runtimeDir, version) === `\\\\?\\pipe\\${name.toLowerCase()}`) {
        versions.add(version)
      }
    }
    return versions
  } catch {
    return null
  }
}
