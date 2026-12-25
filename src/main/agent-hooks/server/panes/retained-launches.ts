import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import { sameAgentStatusTerminalOwner } from '#shared/agent-status/identity/agent-status-terminal-owner'
import type { LaunchAuthority } from './launch-authority'
import type { PaneStatusGate } from './pane-status-gate'

/** The launch a pane keeps after its workspace went, while another host's agent still owns it. */
export class RetainedLaunches {
  constructor(
    private readonly paneGate: Pick<PaneStatusGate, 'restartFenceOf'>,
    private readonly launchAuthority: Pick<LaunchAuthority, 'commitments'>
  ) {}

  /** Whether the pane is fenced to that launch alone. */
  isFenced(paneKey: string): boolean {
    return this.paneGate.restartFenceOf(paneKey)?.allowRetainedOwner === true
  }

  /** The retained launch's token hash, when `incoming` reports from its owner. */
  hashFor(
    paneKey: string,
    incoming: Pick<AgentHookEventPayload, 'connectionId' | 'worktreeId'>
  ): string | undefined {
    const authority = this.launchAuthority.commitments.get(paneKey)
    return this.isFenced(paneKey) &&
      authority?.worktreeId &&
      incoming.worktreeId &&
      sameAgentStatusTerminalOwner(authority, incoming)
      ? authority.launchTokenHash
      : undefined
  }
}
