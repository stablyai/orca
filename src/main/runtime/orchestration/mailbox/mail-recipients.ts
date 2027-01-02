import { ORCA_SESSION_ADDRESS_PREFIX } from '#shared/agent-session/identity/orca-session-address-prefix'
import { isStructuredWorkerHandle } from '#shared/orchestration/workers/structured-worker-handle'
import type { TerminalDeliveryRecheck } from '../../terminal/wait/terminal-delivery-recheck'
import type { AgentMailDeps } from './agent-mail-contract'
import { MailForeground } from './routing/mail-foreground'
import { OrchestrationMailboxDeliveryTarget } from './routing/mailbox-delivery-target'
import { OrchestrationMailboxOwner } from './routing/mailbox-owner'
import { OrchestrationMailboxTerminals } from './routing/mailbox-terminal-identity'

/** Which terminal a mailbox's mail goes to, and which mailbox a terminal reads. */
export type MailRecipients = {
  terminals: OrchestrationMailboxTerminals
  foreground: MailForeground
  mailboxOwner: OrchestrationMailboxOwner
  deliveryTarget: OrchestrationMailboxDeliveryTarget
  /** Whether a handle names a terminal, including one a graph reload cleared the record of. */
  hasTerminal: (handle: string) => boolean
}

export function createMailRecipients(
  deps: AgentMailDeps,
  parts: {
    messageArrived: (mailbox: string, messageType: string) => void
    recheck: () => TerminalDeliveryRecheck
  }
): MailRecipients {
  const { orchestration, records, ptyHost, input } = deps
  const terminals = new OrchestrationMailboxTerminals({
    identity: records.terminalIdentity,
    getPtyForPaneKey: (paneKey) => records.getPtyRecordForPaneKey(paneKey),
    getPtyForHandle: (handle) => records.getTerminalPtyForHandle(handle).pty,
    getLeavesForPty: (ptyId) => records.getLeavesForPty(ptyId),
    getLeafKey: (tabId, leafId) => records.getLeafKey(tabId, leafId),
    paneKeyOf: (pty) => records.paneOfPty(pty).paneKey
  })
  const foreground = createMailForeground(deps, parts.recheck)
  const hasTerminal = (handle: string): boolean => {
    const pty = records.getLivePtyForHandle(handle)?.pty ?? records.getRetainedHandlePty(handle)
    return records.handles.has(handle) || pty !== undefined
  }
  const mailboxOwner = new OrchestrationMailboxOwner({
    getDb: () => orchestration.openedDb,
    getTerminal: (ptyId) => terminals.forPty(ptyId),
    getTerminalProcessIncarnation: (handle) => records.getTerminalProcessIncarnation(handle),
    onRoutedMessageTypes: (mailbox, types) => input.messageWaiters.notifyRouted(mailbox, types),
    onForeignMailboxRouted: parts.messageArrived
  })
  const deliveryTarget = new OrchestrationMailboxDeliveryTarget({
    getDb: () => orchestration.openedDb,
    getMailboxTerminalForPaneKey: (paneKey) => terminals.forPaneKey(paneKey),
    getTerminalForHandle: (handle) => terminals.forHandle(handle),
    hasTerminalHandle: hasTerminal,
    isStructuredSessionOwner: (handle) =>
      isStructuredWorkerHandle(handle) || handle.startsWith(ORCA_SESSION_ADDRESS_PREFIX),
    canProbePtyLiveness: () => Boolean(ptyHost.ptyController?.probePtyLiveness),
    controllerKnowsPtyIsLive: (ptyId) => records.leafPtyAbsence.controllerKnowsPtyIsLive(ptyId),
    isLeafPtyProvenAbsent: (ptyId) => records.leafPtyAbsence.isProvenAbsent(ptyId),
    foregroundShellProbe: (ptyId) => foreground.shellProbe(ptyId)
  })
  return { terminals, foreground, mailboxOwner, deliveryTarget, hasTerminal }
}

function createMailForeground(
  { host, records, ptyHost, output, agents, input }: AgentMailDeps,
  recheck: () => TerminalDeliveryRecheck
): MailForeground {
  return new MailForeground(
    {
      getPty: (ptyId) => records.ptysById.get(ptyId),
      getPtyController: () => ptyHost.ptyController,
      getOutputSequence: (ptyId) => output.getPtyOutputSequence(ptyId),
      getPaneAgent: (ptyId) => agents.getPaneTerminalAgent(ptyId),
      readLaunchedAgentForeground: (ptyId, agent, seen) =>
        agents.readLaunchedAgentForeground(ptyId, agent, seen),
      readEditorOpen: (ptyId, front) => input.terminalInputHolds.readEditorOpen(ptyId, front),
      getDeliveryRecheck: recheck
    },
    {
      checkPresence: (paneKey) => host.inputs.checkHookAgentPresence?.(paneKey),
      observed: (paneKey) => host.inputs.readObservedAgentStatusPaneIdentity(paneKey),
      paneIdentity: (paneKey) => agents.readPaneAgentIdentity(paneKey, null)
    },
    records.ptyPaneKeys,
    agents.tuiIdleEvidenceSource,
    agents.screenIdle
  )
}
