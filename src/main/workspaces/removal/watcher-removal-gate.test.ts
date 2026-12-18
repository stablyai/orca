import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  acquireWatcherRemovalGate,
  beginTerminalInstall,
  beginWatcherInstall,
  TerminalRemovalInProgressError,
  WatcherRemovalInProgressError
} from './watcher-removal-gate'

const repo = path.resolve('/tmp/removal-gate-repo')
const nested = path.join(repo, '.topo', 'workspaces', 'feature')

describe('removal fence for terminals', () => {
  it('admits a terminal above the removed workspace but fences terminals inside it and ancestor watchers', () => {
    const gate = acquireWatcherRemovalGate(nested)
    try {
      expect(() => beginTerminalInstall(repo)()).not.toThrow()
      expect(() => beginTerminalInstall(path.join(nested, 'src'))).toThrow(
        TerminalRemovalInProgressError
      )
      expect(() => beginWatcherInstall(repo)).toThrow(WatcherRemovalInProgressError)
    } finally {
      gate.release()
    }
  })
})
