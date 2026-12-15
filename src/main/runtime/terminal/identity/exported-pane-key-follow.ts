import { agentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'

type ExportedPaneKeyPty = Pick<RuntimePtyWorktreeRecord, 'ptyId' | 'connected' | 'spawnPaneKey'>

/** True when any connected PTY carries an exported spawnPaneKey that could follow a re-homed pane. */
export function hasConnectedExportedPaneKey(records: Iterable<ExportedPaneKeyPty>): boolean {
  for (const pty of records) {
    if (pty.connected && pty.spawnPaneKey) {
      return true
    }
  }
  return false
}

/**
 * A live terminal shown in a pane other than the one its env exported (a restart re-homed it into
 * a new tab) keeps posting hooks under the exported key, so that key's agent status follows it.
 * Run over every record at once: when another live terminal also exported or shows either key, or
 * the terminal is back in its exported pane, the status returns under the exported key.
 */
export function followExportedPaneKeys<T extends ExportedPaneKeyPty>(
  records: Iterable<T>,
  paneKeyOf: (pty: T) => string | null
): void {
  const connected: T[] = []
  let hasSpawnPaneKey = false
  for (const pty of records) {
    if (!pty.connected) {
      continue
    }
    if (pty.spawnPaneKey) {
      hasSpawnPaneKey = true
    }
    connected.push(pty)
  }
  if (!hasSpawnPaneKey) {
    return
  }
  const claimants = new Map<string, number>()
  const paneKeys: (string | null)[] = []
  for (const pty of connected) {
    const paneKey = paneKeyOf(pty)
    paneKeys.push(paneKey)
    if (pty.spawnPaneKey) {
      claimants.set(pty.spawnPaneKey, (claimants.get(pty.spawnPaneKey) ?? 0) + 1)
    }
    if (paneKey && paneKey !== pty.spawnPaneKey) {
      claimants.set(paneKey, (claimants.get(paneKey) ?? 0) + 1)
    }
  }
  for (let i = 0; i < connected.length; i++) {
    const { ptyId, spawnPaneKey } = connected[i]!
    const paneKey = paneKeys[i]
    if (!spawnPaneKey || !paneKey) {
      continue
    }
    const follows =
      paneKey !== spawnPaneKey && claimants.get(spawnPaneKey) === 1 && claimants.get(paneKey) === 1
    if (!follows) {
      agentHookServer.returnPaneAuthority(spawnPaneKey, ptyId)
    } else if (agentHookServer.resolvePaneAuthorityOwner(spawnPaneKey) !== paneKey) {
      agentHookServer.transferPaneAuthority(spawnPaneKey, paneKey, ptyId, Date.now(), {
        authorityVerified: true
      })
    }
  }
}
