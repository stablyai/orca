// The rows of one crew snapshot, filled section by section: a party already listed keeps its first row.

import {
  emptyCrew,
  type OrchestrationCrewRow,
  type OrchestrationCrewSnapshot
} from '#shared/orchestration/orchestration-crew'
import { isPublicOrchestrationAddress } from '#shared/orchestration/mailbox/orchestration-agent-reference'
import type { CrewHostDerivation } from './crew-host-derivation'
import type { crewParentRelations } from './crew-parent-relations'
import type { Party } from './crew-parties'
import type { CrewAssignmentRow } from './crew-query'
import type { CrewActionCandidate } from './crew-recipient-availability'
import type { createCrewRowReader } from './crew-row'
import type { partiesWithQuestions, trafficWithOthers } from './crew-snapshot-parties'

type WorkerRelations = NonNullable<ReturnType<CrewHostDerivation['relations']['get']>>
type Approvals = ReturnType<CrewHostDerivation['sourceInputs']['approvals']>

export class CrewSnapshotRows {
  readonly snapshot: OrchestrationCrewSnapshot
  private readonly rows = new Map<string, OrchestrationCrewRow>()
  private readonly actions = new Map<OrchestrationCrewRow, CrewActionCandidate>()

  constructor(private readonly readRow: ReturnType<typeof createCrewRowReader>) {
    this.snapshot = emptyCrew('ok')
  }

  addWorkers(
    self: Party,
    relations: WorkerRelations,
    approvals: ReadonlyMap<string, Approvals>
  ): void {
    for (const { assignment, worker, parent } of relations) {
      if (parent.address === self.address) {
        const row = this.addRow(worker, 'worker', assignment, `dispatch:${assignment.id}`)
        const own = approvals.get(assignment.id)
        if (own) {
          row.approvals = own
        }
        this.snapshot.sections.managing.push(row)
      }
    }
  }

  addManagers(relations: ReturnType<typeof crewParentRelations>): void {
    for (const relation of relations) {
      const row = this.addRow(relation.parent, 'manager', relation.assignment, relation.address)
      row.partyKey = relation.key
      this.snapshot.sections.managedBy.push(row)
    }
  }

  /** Shows each party's latest message and latest reply; a party not listed yet joins as a peer. */
  addConversations(traffic: ReturnType<typeof trafficWithOthers>): void {
    for (const { message, target } of traffic) {
      const row =
        this.rows.get(target.address) ?? this.addPeer(target, conversationSendAddress(target))
      const line = {
        preview: preview(message.body),
        at: message.created_at,
        sequence: message.sequence
      }
      if (!row.latest || message.sequence > row.latest.sequence) {
        row.latest = { direction: message.direction, ...line }
      }
      if (message.direction === 'from' && (!row.reply || message.sequence > row.reply.sequence)) {
        row.reply = line
      }
    }
  }

  addPendingQuestions(waiting: ReturnType<typeof partiesWithQuestions>): void {
    for (const [address, { target, question }] of waiting) {
      const row = this.rows.get(address) ?? this.addPeer(target, target.address)
      row.pendingQuestion = { preview: preview(question.body), at: question.created_at }
    }
  }

  /** Every row's party with the address its section prefers. */
  sendCandidates(): CrewActionCandidate[] {
    return [...this.actions.values()]
  }

  setSendAddresses(available: ReadonlyMap<CrewActionCandidate, string>): void {
    for (const [row, candidate] of this.actions) {
      const address = available.get(candidate)
      if (address && isPublicOrchestrationAddress(address)) {
        row.sendAddress = address
      }
    }
  }

  private addPeer(target: Party, sendAddress: string | undefined): OrchestrationCrewRow {
    const row = this.addRow(target, 'peer', undefined, sendAddress)
    this.snapshot.sections.talkingWith.push(row)
    return row
  }

  private addRow(
    target: Party,
    role: OrchestrationCrewRow['role'],
    assignment: CrewAssignmentRow | undefined,
    sendAddress: string | undefined
  ): OrchestrationCrewRow {
    const row = this.readRow(target, role, assignment)
    this.actions.set(row, { party: target, preferred: sendAddress })
    this.rows.set(target.address, row)
    return row
  }
}

function conversationSendAddress(target: Party): string | undefined {
  if (target.orcaSessionId) {
    return target.address
  }
  return (
    target.terminalHandle ??
    (target.address.startsWith('dispatch:') || target.address.startsWith('run:')
      ? target.address
      : undefined)
  )
}

function preview(body: string): string {
  // One extra UTF-16 unit distinguishes a full ASCII preview from a longer body.
  const bytes = Buffer.from(body.slice(0, 1025))
  return bytes.length <= 1024
    ? body
    : `${bytes
        .subarray(0, 1021)
        .toString('utf8')
        .replace(/\uFFFD$/, '')}…`
}
