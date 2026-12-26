import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { digestPayload } from '../item-lifecycle/journal-payload-bounds'

export const codexToolTurnKey = (row: AgentJournalRenderItem) =>
  `codex-kept-tool:${digestPayload(JSON.stringify([row.itemId, row.revision]))}`
