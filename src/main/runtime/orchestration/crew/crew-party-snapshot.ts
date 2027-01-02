import { crewRecipientAvailability, type CrewActionCandidate } from './crew-recipient-availability'
import {
  emptyCrew,
  type OrchestrationCrewSnapshot,
  type OrchestrationCrewRow
} from '#shared/orchestration/orchestration-crew'
import { parseOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { isPublicOrchestrationAddress } from '#shared/orchestration/mailbox/orchestration-agent-reference'
import { createCrewRowReader } from './crew-row'
import type { CrewAssignmentRow } from './crew-query'
import type { Party } from './crew-parties'
import { crewParentRelations } from './crew-parent-relations'
import { createCrewHostDerivation } from './crew-host-derivation'
import { federatedMessageNamesOnlyHome } from '../workers/reports/dispatch-report-mailbox'
import { workerReportRefusal } from '../workers/reports/worker-report-admission'
import { isEquivalentPaneKey } from '../db/pane-key-match'
import type { CrewReadDependencies } from './crew-read-dependencies'
import type { CrewRelevance } from './crew-changes'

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

export function buildCrewSnapshot(
  address: string,
  deps: CrewReadDependencies,
  host = createCrewHostDerivation(deps),
  /** Collects the panes, chats and dispatches the rows read, so unrelated wakes can be skipped. */
  relevance?: CrewRelevance
): OrchestrationCrewSnapshot {
  deps = { ...host.deps, now: deps.now }
  const db = deps.db
  if (!db) {
    return emptyCrew(deps.retainedDbExists ? 'unknown' : 'ok')
  }
  const now = deps.now ?? Date.now()
  const identity = deps.openIdentityRead?.()
  if (identity) {
    deps = { ...deps, ...identity }
  }
  const registry = host.registry.fork(identity)
  const { party, alias, addressOf, getParty, aliasesFor } = registry
  const readRow = createCrewRowReader({ db, deps, host, now, relevance })
  const hydrate = (addresses: string[], panes: string[] = []) => {
    const provenance = host.sourceInputs.provenance(addresses, panes)
    for (const family of [provenance.local, provenance.remote]) {
      for (const row of family) {
        const worker = party(row.session, row.handle, row.pane, `dispatch:${row.id}`, row.process)
        if (worker) {
          alias(`dispatch:${row.id}`, worker.address)
        }
      }
    }
  }
  const addCoordinators = (runAddresses: string[]) => {
    for (const run of host.sourceInputs.runInputs(runAddresses)) {
      const coordinator = party(run.session, run.handle, run.pane, `run:${run.id}`)
      if (coordinator) {
        alias(`run:${run.id}`, coordinator.address)
      }
    }
  }
  const rawSession = parseOrcaSessionAddress(address)
  let self = party(
    rawSession,
    rawSession ? null : address,
    rawSession ? null : deps.paneForHandle(address),
    address
  )
  if (!self) {
    return emptyCrew('unknown')
  }
  hydrate(aliasesFor(self.address), self.paneKey ? [self.paneKey] : [])
  self = getParty(addressOf(self.address) ?? self.address) ?? self
  const remoteAttachment = self.paneKey
    ? host.sourceInputs.activeRemoteAttachmentForPane(self.paneKey)
    : undefined
  const canAddressPeer = (to: string | undefined) =>
    !remoteAttachment ||
    (to !== undefined &&
      federatedMessageNamesOnlyHome({ to }, remoteAttachment.run) &&
      !workerReportRefusal({
        dispatchId: remoteAttachment.id,
        from: self.address,
        workerState: remoteAttachment.remoteRoute?.stopping ? 'stopping' : undefined,
        processCurrent: Boolean(
          remoteAttachment.pane &&
          self.paneKey &&
          isEquivalentPaneKey(remoteAttachment.pane, self.paneKey) &&
          remoteAttachment.process &&
          self.terminalHandle &&
          remoteAttachment.process === deps.processForHandle?.(self.terminalHandle)
        )
      }))
  const ownedRunAddresses = host.sourceInputs.ownedRuns(self)
  addCoordinators(ownedRunAddresses)
  const selfAliases = () => aliasesFor(self.address)
  relevance?.addSelf(self, selfAliases(), remoteAttachment?.id)
  const traffic = host.sourceInputs.traffic(selfAliases(), now)
  const questions = host.sourceInputs.questions(selfAliases())
  hydrate([
    ...new Set([
      ...traffic.map((message) => message.peer),
      ...questions.map((question) => `dispatch:${question.dispatch_id}`)
    ])
  ])
  const attention = new Map<string, { target: Party; question: (typeof questions)[number] }>()
  for (const question of questions) {
    const address = `dispatch:${question.dispatch_id}`
    const targetAddress = addressOf(address) ?? party(null, null, null, address)?.address
    if (targetAddress && targetAddress !== self.address && !attention.has(targetAddress)) {
      attention.set(targetAddress, { target: getParty(targetAddress)!, question })
    }
  }
  addCoordinators(traffic.map((message) => message.peer))
  const rows = new Map<string, OrchestrationCrewRow>()
  const actions = new Map<OrchestrationCrewRow, CrewActionCandidate>()
  const addRow = (
    target: Party,
    role: OrchestrationCrewRow['role'],
    assignment?: CrewAssignmentRow,
    sendAddress?: string
  ): OrchestrationCrewRow => {
    const row = readRow(target, role, assignment)
    actions.set(row, { party: target, preferred: sendAddress })
    rows.set(target.address, row)
    return row
  }
  const snapshot = emptyCrew('ok')
  const approvals = Map.groupBy(
    host.sourceInputs.approvals(selfAliases()),
    ({ approval }) => approval.worker.dispatchId
  )
  for (const { assignment, worker, parent } of host.relations.get(self.address) ?? []) {
    if (parent.address === self.address) {
      const row = addRow(worker, 'worker', assignment, `dispatch:${assignment.id}`)
      const own = approvals.get(assignment.id)
      if (own) {
        row.approvals = own
      }
      snapshot.sections.managing.push(row)
    }
  }
  const parents = host.sourceInputs.parentInputs(selfAliases(), self.paneKey ? [self.paneKey] : [])
  for (const relation of crewParentRelations(parents, self, registry, deps)) {
    const row = addRow(relation.parent, 'manager', relation.assignment, relation.address)
    row.partyKey = relation.key
    snapshot.sections.managedBy.push(row)
  }
  const selectedTraffic = traffic.flatMap((message) => {
    let targetAddress = addressOf(message.peer)
    if (!targetAddress) {
      const parsed = parseOrcaSessionAddress(message.peer)
      targetAddress = party(parsed, parsed ? null : message.peer, null, message.peer)?.address
    }
    if (!targetAddress || targetAddress === self.address) {
      return []
    }
    return [{ message, target: getParty(targetAddress)! }]
  })
  for (const { message, target } of selectedTraffic) {
    const targetAddress = target.address
    let row = rows.get(targetAddress)
    if (!row) {
      const sendAddress = target.orcaSessionId
        ? target.address
        : (target.terminalHandle ??
          (target.address.startsWith('dispatch:') || target.address.startsWith('run:')
            ? target.address
            : undefined))
      row = addRow(target, 'peer', undefined, sendAddress)
      snapshot.sections.talkingWith.push(row)
    }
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
  for (const [address, { target, question }] of attention) {
    let row = rows.get(address)
    if (!row) {
      row = addRow(target, 'peer', undefined, target.address)
      snapshot.sections.talkingWith.push(row)
    }
    row.pendingQuestion = { preview: preview(question.body), at: question.created_at }
  }
  const available = crewRecipientAvailability(
    host,
    self,
    [...actions.values()],
    deps,
    canAddressPeer,
    Boolean(remoteAttachment)
  )
  for (const [row, candidate] of actions) {
    const address = available.get(candidate)
    if (address && isPublicOrchestrationAddress(address)) {
      row.sendAddress = address
    }
  }
  return snapshot
}
