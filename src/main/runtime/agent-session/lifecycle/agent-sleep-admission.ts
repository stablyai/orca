import type { AgentResumeDeps } from './agent-resume-contract'

/** Agent Sleep never takes an agent owed orchestration mail or one a Dispatch is still handing work to. */
export function assertAgentSleepAdmitted(
  { mail, orchestration }: Pick<AgentResumeDeps, 'mail' | 'orchestration'>,
  ptyId: string
): void {
  const terminal = mail.mailboxTerminals.forPty(ptyId)
  if (!terminal) {
    return
  }
  const db = orchestration.openedDb
  const isBeingDispatched = terminal.paneKeys.some(
    (paneKey) =>
      db?.dispatchLookup.getActiveDispatchForIdentity(terminal.handle, paneKey)?.status ===
      'pending'
  )
  if (isBeingDispatched || mail.orchestrationMailboxNotifications.hasDeliverableMail(terminal)) {
    throw new Error('orchestration_busy')
  }
}
