import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { agentSessionAccountHomePath } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  AGENT_SESSION_FOUNDING_FENCE,
  type AgentSessionConversationView
} from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { agentSessionProviderHandleChainHead } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { compareAgentJournalItems } from '../../../../shared/agent-session/journal/agent-session-journal-position'
import { agentJournalLinkageFields } from '../../../../shared/agent-session/journal/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionJournal } from '../../../native-chat/agent-session-journal/journal-store'
import { usableJournalHistoryOrigin } from '../../../native-chat/agent-session-journal/context-epochs/journal-history-origin'
import { decodeJsonlReplacementItems } from '../../../native-chat/agent-session-journal/history-import/journal-jsonl-import'
import { LEGACY_IMPORT_BLOCK_LIMITS } from '../../../native-chat/agent-session-journal/history-import/journal-transcript-import-limits'
import { codexPhysicalRolloutId } from '../../../native-chat/transcript-history/codex/codex-rollout-history-source'
import { findCodexAdoptionRollout } from './codex-adoption-rollout'

export async function refreshImportedCodexHistory(
  record: Pick<
    AgentSessionConversationView,
    'provider' | 'currentFence' | 'providerHandleChain' | 'accountHome'
  > & {
    location: Pick<AgentSessionConversationView['location'], 'wslDistro'>
    ownerObservation: Pick<AgentSessionConversationView['ownerObservation'], 'claimStatus'>
  },
  journal: AgentSessionJournal
): Promise<void> {
  if (
    record.provider !== 'codex' ||
    record.location.wslDistro ||
    record.currentFence !== AGENT_SESSION_FOUNDING_FENCE ||
    record.ownerObservation.claimStatus !== 'released'
  ) {
    return
  }
  const head = agentSessionProviderHandleChainHead(record.providerHandleChain)
  const home = agentSessionAccountHomePath(record.accountHome)
  if (head?.origin !== 'adopted' || !home) {
    return
  }
  const id = head.handle.nativeId
  const reads = journal.reads
  const expectedPhysicalCursor = await reads.physicalCursor()
  const origin = usableJournalHistoryOrigin(await reads.historyOrigin())
  if (
    origin?.kind !== 'legacy_import' ||
    origin.providerHandle.kind !== 'codex' ||
    origin.providerHandle.threadId !== id ||
    (await reads.input({ kind: 'capture-keys', present: [] })).keys.length ||
    (await reads.runningTurn())
  ) {
    return
  }

  const store = join(home, 'sessions')
  const path = await findCodexAdoptionRollout(store, id)
  if (!path || codexPhysicalRolloutId(path) === id) {
    return
  }
  const { items } = await decodeJsonlReplacementItems({
    agent: 'codex',
    transcriptAgent: 'codex',
    sessionId: id,
    filePath: path,
    codexSessionsDirs: [store],
    limits: LEGACY_IMPORT_BLOCK_LIMITS
  })
  if (items.length === 0) {
    throw new Error('The current Codex history could not be read.')
  }
  const currentIds = items.map(({ identity }) => agentJournalItemKey(identity))
  const currentById = new Map(items.map((item, index) => [currentIds[index]!, item]))
  const previous: Pick<AgentJournalRenderItem, 'itemId' | 'sequence' | 'sequenceIndex'>[] = []
  let sameContent = true
  await reads.visitItems({}, (itemId, sequence, body, attribution, item) => {
    if (!sameContent) {
      return
    }
    const current = currentById.get(itemId)
    sameContent =
      current !== undefined &&
      isDeepStrictEqual(body, current.body) &&
      (current.observedAt === undefined || current.observedAt === item.observedAt) &&
      (current.turnScope === undefined ||
        isDeepStrictEqual(attribution.turnScope, current.turnScope)) &&
      isDeepStrictEqual(agentJournalLinkageFields(attribution), agentJournalLinkageFields(current))
    previous.push({ itemId, sequence, sequenceIndex: item.sequenceIndex })
  })
  // The visit pages by storage ordinal, which can differ from the journal's display order.
  if (
    sameContent &&
    previous.length === currentIds.length &&
    previous
      .sort(compareAgentJournalItems)
      .every(({ itemId }, index) => itemId === currentIds[index])
  ) {
    return
  }
  await journal.write({
    kind: 'epoch-replace',
    reason: 'legacy_import',
    fence: record.currentFence,
    expectedPhysicalCursor,
    items
  })
}
