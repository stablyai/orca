import type { RuntimePtyTitleTrackerEntry } from '../records/runtime-terminal-state-records'
import { CommandCodeCompletion } from './command-code-completion'
import type { PtyOutputSequences } from './pty-output-sequences'
import { TerminalAgentStatusPublisher } from './terminal-derived-agent-facts'
import type { TerminalOutputDeps } from './terminal-output-contract'
import { TerminalPaneAttribution } from './terminal-pane-attribution'
import { TerminalSideEffects } from './terminal-side-effects'

/** Publishes what `TerminalOutputPart` scans from output, each fact under the panes it belongs to. */
export function createTerminalOutputPublishers(
  { host, records, events, agents, input, mail }: TerminalOutputDeps,
  titleTrackers: Map<string, RuntimePtyTitleTrackerEntry>,
  outputSequences: PtyOutputSequences
) {
  const paneAttribution = new TerminalPaneAttribution({
    getPty: (ptyId) => records.ptysById.get(ptyId),
    getLeaves: (ptyId) => records.getLeavesForPty(ptyId),
    paneKeyOf: (leaf) => records.makeRuntimePaneKey(leaf),
    paneOf: (pty) => records.paneOfPty(pty),
    terminalHandleOf: (paneKey) => agents().getAgentStatusTerminalHandleForPaneKey(paneKey),
    hasStatusListener: () => Boolean(host.inputs.onTerminalAgentStatus)
  })

  const terminalSideEffects = new TerminalSideEffects({
    trackers: () => titleTrackers,
    getPty: (ptyId) => records.ptysById.get(ptyId),
    getOutputSequence: (ptyId) => outputSequences.of(ptyId),
    paneOf: (ptyId) => paneAttribution.sideEffectPane(ptyId),
    isOwnerPtyId: (ptyId) => records.isOwnerPtyId(ptyId),
    getLocalListener: () => host.inputs.onTerminalSideEffects,
    onAgentGone: (ptyId) => mail().orchestrationMailboxPointerDelivery.holds.forgetPty(ptyId),
    countClientListeners: () => events.countTerminalSideEffectConsumingClientEventListeners(),
    emitClientEvent: (event) => events.emitClientEvent(event)
  })

  const agentStatusPublisher = new TerminalAgentStatusPublisher({
    hasPty: (ptyId) => records.ptysById.has(ptyId),
    targetsOf: (ptyId) => paneAttribution.statusTargets(ptyId),
    isStoppedReversibly,
    recordPromptLifecycle: (ptyId, status) => input().agentPromptLifecycles.record(ptyId, status),
    statusListener: () => host.inputs.onTerminalAgentStatus,
    facetListener: () => host.inputs.onTerminalProgramStatusFacet,
    resumeListener: () => host.inputs.onTerminalProgramResume
  })

  const commandCodeCompletion = new CommandCodeCompletion({
    getPty: (ptyId) => records.ptysById.get(ptyId),
    targetsOf: (ptyId) => paneAttribution.statusTargets(ptyId),
    isStoppedReversibly,
    readStatusRow: (paneKey) => host.inputs.getAgentStatusSnapshotForPane?.(paneKey)[0],
    publishStatus: (event) => host.inputs.onTerminalAgentStatus?.(event),
    recordFact: (ptyId, fact) => terminalSideEffects.record(ptyId, fact)
  })

  function isStoppedReversibly(ptyId: string): boolean {
    return records.intentionalPtyStops
      .claimExit(ptyId, records.ptysById.get(ptyId)?.incarnationId)
      .includes('reversible')
  }

  return { terminalSideEffects, agentStatusPublisher, commandCodeCompletion }
}
