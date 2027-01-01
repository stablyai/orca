import type { AcpCompaction } from '../turns/acp-compaction-turn'
import type { AcpProvisionalFailureNotices } from './acp-provisional-failure-notices'

export type AcpPromptTurn = {
  clientMessageId: string
  turn: string
  requestedAt: number
  opened: boolean
  /** Opened, and not yet accepted. */
  held?: boolean
  durationMs?: number
  // A command can quote a session-loss notice. Its text informs the row, never session recovery.
  compaction?: AcpCompaction & {
    notices: AcpProvisionalFailureNotices
  }
}

/**
 * `compactionTurn`: the host's `/compact` turn, already begun. `adopted`: an earlier app's prompt a
 * kept agent still runs, its turn saved already. `renumber`: the replay lacks that turn's first
 * lines, so its unnumbered messages take rows of their own, keyed by this.
 */
export type AcpPromptOpening = [compactionTurn?: string, adopted?: boolean, renumber?: string]
