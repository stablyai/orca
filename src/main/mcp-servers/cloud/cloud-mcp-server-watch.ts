// Runs the Orca Cloud MCP sync on a cloud workspace's orcad: once at start, then whenever orca-sandbox-env
// rewrites the list (boot, and each refresh after a server edit). One sync at a time; a change during one
// runs once more after it, so the last list always wins.
import { watch } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { errorMessage } from '../../../shared/errors/error-message'
import { cloudMcpListPath, parseCloudMcpList, type CloudMcpServer } from './cloud-mcp-list'

type CloudMcpWatchDeps = {
  path?: string
  read?: (path: string) => Promise<string | null>
  sync?: (servers: readonly CloudMcpServer[]) => Promise<boolean>
  /** Tells clients the host's list changed (as a plugin sync does). */
  changed: () => void
  log?: (message: string) => void
}

const readText = (path: string): Promise<string | null> => readFile(path, 'utf8').catch(() => null)

/** Returns a stop function; a no-op where the process has no uid (never a cloud workspace). */
export function startCloudMcpServerSync(deps: CloudMcpWatchDeps): () => void {
  const uid = process.getuid?.()
  const path = deps.path ?? (uid === undefined ? null : cloudMcpListPath(uid))
  if (!path) {
    return () => {}
  }
  const read = deps.read ?? readText
  const log = deps.log ?? console.warn
  const sync =
    deps.sync ??
    (async (servers: readonly CloudMcpServer[]) => {
      const { syncCloudMcpServers } = await import('./cloud-mcp-server-sync')
      return syncCloudMcpServers(servers)
    })
  let running = false
  let again = false
  const run = async (): Promise<void> => {
    if (running) {
      again = true
      return
    }
    running = true
    try {
      do {
        again = false
        try {
          if (await sync(parseCloudMcpList(await read(path)))) {
            deps.changed()
          }
        } catch (error) {
          log(`[mcp-servers] could not sync Orca Cloud servers: ${errorMessage(error)}`)
        }
      } while (again)
    } finally {
      running = false
    }
  }
  void run()
  let stop = (): void => {}
  try {
    // orca-sandbox-env replaces files by rename, so watch the directory for this file's name.
    const watcher = watch(dirname(path), { persistent: false }, (_event, name) => {
      if (!name || name === basename(path)) {
        void run()
      }
    })
    watcher.on('error', () => {})
    stop = () => watcher.close()
  } catch {
    // No directory (no session env yet): the start-up sync above is all there is until orcad restarts.
  }
  return stop
}
