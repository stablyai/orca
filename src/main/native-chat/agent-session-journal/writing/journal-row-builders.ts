import { journalItemEchoFields, type JournalItemEcho } from '../projection/journal-item-echo'
import type { AgentJournalTurnScope } from '../../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import {
  type AgentJournalItemBody,
  type AgentJournalProducerLinkage,
  journalRowSchemaVersion
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalLinkageFields } from '../../../../shared/agent-session/journal/agent-session-journal-producer'
import { journalItemOwnerFence } from '../projection/journal-item-provenance'
import type { JournalReducerState } from '../projection/journal-reducer'
import type { JournalItemRow } from '../durable-rows/journal-row-schema'
import { boundRunningToolOutput } from '../item-lifecycle/journal-payload-bounds'
import { turnEndAfterStop } from '../context-epochs/journal-stop-turn-end'
import { nextJournalItemRevision } from '../projection/journal-item-revision'
import {
  journalLifecycleMutationItemId,
  type JournalItemAddress
} from './journal-lifecycle-mutation'

export function journalRowBase(
  epoch: string,
  seq: number,
  fence: number,
  ts: number,
  bodies: readonly { kind: string }[] = []
): { v: number; epoch: string; seq: number; fence: number; ts: number } {
  return { v: journalRowSchemaVersion(bodies), epoch, seq, fence, ts }
}

export function buildJournalItemRow(
  input: JournalItemAddress & {
    echoOf?: JournalItemEcho['echoOf']
    state: JournalReducerState
    body: AgentJournalItemBody
    seq: number
    fence: number
    ownerFence?: number
    executionOwner?: number
    ts: number
    recovered?: true
    linkage?: AgentJournalProducerLinkage
    turnScope: AgentJournalTurnScope
    revisions?: Map<string, number>
  }
): JournalItemRow {
  const itemId = journalLifecycleMutationItemId(input)
  const resolved = input.state.aliases.get(itemId) ?? itemId
  // Recreated items must outrank tombstones or the reducer will discard them.
  const revision = nextJournalItemRevision(input.state, itemId, input.revisions)
  const body = boundRunningToolOutput(turnEndAfterStop(input.state, resolved, input.body))
  return {
    kind: 'item',
    ...journalItemEchoFields(input),
    itemId,
    revision,
    body,
    ...journalRowBase(input.state.epoch, input.seq, input.fence, input.ts, [body]),
    ownerFence: journalItemOwnerFence(input.state, resolved, input),
    ...(input.executionOwner === undefined ? {} : { executionOwner: input.executionOwner }),
    ...(input.recovered ? { recovered: input.recovered } : {}),
    turnScope: input.turnScope,
    ...agentJournalLinkageFields(input.linkage)
  }
}
