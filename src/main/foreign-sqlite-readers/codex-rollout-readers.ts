import {
  ForeignSqliteReaderLane,
  type ForeignSqliteReaderLaneSettings
} from './foreign-sqlite-reader-lane'
import {
  parseCodexGoneRunRolloutRead,
  type CodexGoneRunRolloutRead,
  type CodexGoneRunRolloutQuery
} from './foreign-sqlite-reader-protocol'

// Ordinary transcript discovery must not consume the recovery queue's deadline.
export function createCodexRolloutReaders(settings: ForeignSqliteReaderLaneSettings) {
  const createLane = () =>
    new ForeignSqliteReaderLane<CodexGoneRunRolloutRead>(
      'codexGoneRunRollout',
      parseCodexGoneRunRolloutRead,
      () => ({ status: 'unavailable' }),
      { ...settings, deadlineIncludesQueue: true }
    )
  const recovery = createLane()
  const discovery = createLane()
  return {
    read(query: CodexGoneRunRolloutQuery, purpose: 'recovery' | 'discovery' = 'recovery') {
      const key = JSON.stringify([query.codexHomePath, query.sqliteHomeEnv, query.threadId])
      const lane = purpose === 'discovery' ? discovery : recovery
      return lane.read(key, (id) => ({ id, kind: 'codexGoneRunRollout', ...query }))
    },
    dispose() {
      recovery.dispose()
      discovery.dispose()
    }
  }
}
