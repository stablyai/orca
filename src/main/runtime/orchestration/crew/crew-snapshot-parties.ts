// Who a crew snapshot is about: the asking party, and everyone its work and mail name.

import { parseOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { isEquivalentPaneKey } from '../db/pane-key-match'
import { federatedMessageNamesOnlyHome } from '../workers/reports/dispatch-report-mailbox'
import { workerReportRefusal } from '../workers/reports/worker-report-admission'
import type { CrewHostDerivation } from './crew-host-derivation'
import type { createCrewPartyRegistry, Party } from './crew-parties'
import type { CrewReadDependencies } from './crew-read-dependencies'

type CrewPartyRegistry = ReturnType<typeof createCrewPartyRegistry>
type SourceInputs = CrewHostDerivation['sourceInputs']
type CrewTraffic = ReturnType<SourceInputs['traffic']>[number]
type CrewQuestion = ReturnType<SourceInputs['questions']>[number]

/** The party that asks, with its own Dispatches known; undefined for an address that names nobody. */
export function findAskingParty(
  address: string,
  host: CrewHostDerivation,
  registry: CrewPartyRegistry,
  deps: CrewReadDependencies
): Party | undefined {
  const session = parseOrcaSessionAddress(address)
  const self = registry.party(
    session,
    session ? null : address,
    session ? null : deps.paneForHandle(address),
    address
  )
  if (!self) {
    return undefined
  }
  addWorkerParties(
    host,
    registry,
    registry.aliasesFor(self.address),
    self.paneKey ? [self.paneKey] : []
  )
  return registry.getParty(registry.addressOf(self.address) ?? self.address) ?? self
}

/** Makes the worker of every Dispatch these addresses or panes name known by that Dispatch too. */
export function addWorkerParties(
  host: CrewHostDerivation,
  registry: CrewPartyRegistry,
  addresses: string[],
  panes: string[] = []
): void {
  const provenance = host.sourceInputs.provenance(addresses, panes)
  for (const family of [provenance.local, provenance.remote]) {
    for (const row of family) {
      const worker = registry.party(
        row.session,
        row.handle,
        row.pane,
        `dispatch:${row.id}`,
        row.process
      )
      if (worker) {
        registry.alias(`dispatch:${row.id}`, worker.address)
      }
    }
  }
}

/** Makes the coordinator of every Run these addresses name known by that Run too. */
export function addCoordinatorParties(
  host: CrewHostDerivation,
  registry: CrewPartyRegistry,
  runAddresses: string[]
): void {
  for (const run of host.sourceInputs.runInputs(runAddresses)) {
    const coordinator = registry.party(run.session, run.handle, run.pane, `run:${run.id}`)
    if (coordinator) {
      registry.alias(`run:${run.id}`, coordinator.address)
    }
  }
}

/** Another host's worker may write only home, and only while its own process still holds the Dispatch. */
export function peerAddressRule(
  self: Party,
  remoteAttachment: ReturnType<SourceInputs['activeRemoteAttachmentForPane']>,
  deps: CrewReadDependencies
): (to: string | undefined) => boolean {
  return (to) =>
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
}

/** Each other party that waits for an answer, with the first question listed for it. */
export function partiesWithQuestions(
  questions: readonly CrewQuestion[],
  self: Party,
  registry: CrewPartyRegistry
): Map<string, { target: Party; question: CrewQuestion }> {
  const waiting = new Map<string, { target: Party; question: CrewQuestion }>()
  for (const question of questions) {
    const address = `dispatch:${question.dispatch_id}`
    const targetAddress =
      registry.addressOf(address) ?? registry.party(null, null, null, address)?.address
    if (targetAddress && targetAddress !== self.address && !waiting.has(targetAddress)) {
      waiting.set(targetAddress, { target: registry.getParty(targetAddress)!, question })
    }
  }
  return waiting
}

/** Every message with another party, beside that party. */
export function trafficWithOthers(
  traffic: readonly CrewTraffic[],
  self: Party,
  registry: CrewPartyRegistry
): { message: CrewTraffic; target: Party }[] {
  return traffic.flatMap((message) => {
    let targetAddress = registry.addressOf(message.peer)
    if (!targetAddress) {
      const session = parseOrcaSessionAddress(message.peer)
      targetAddress = registry.party(
        session,
        session ? null : message.peer,
        null,
        message.peer
      )?.address
    }
    if (!targetAddress || targetAddress === self.address) {
      return []
    }
    return [{ message, target: registry.getParty(targetAddress)! }]
  })
}
