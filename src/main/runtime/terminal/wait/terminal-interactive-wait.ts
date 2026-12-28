import type {
  RuntimeTerminalAgentStatus,
  RuntimeTerminalInteractiveWait
} from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { TERMINAL_INTERACTIVE_WAIT_PROBE_TIMEOUT_MS } from './terminal-interactive-probe-budget'
import type { TerminalInteractiveWaitEvidence } from './interactive-wait-evidence'

export type TerminalInteractiveWaitsHost = {
  getPtyId(handle: string): string
  readEvidence(
    handle: string,
    ptyId: string
  ): TerminalInteractiveWaitEvidence | Promise<TerminalInteractiveWaitEvidence | undefined>
  getAgentStatus(handle: string): Promise<RuntimeTerminalAgentStatus>
}

/** Whether the agent in a terminal is stopped on a question a person must answer. */
export class TerminalInteractiveWaits {
  private readonly probesByPtyId = new Map<
    string,
    Promise<RuntimeTerminalAgentStatus | undefined>
  >()

  constructor(private readonly host: TerminalInteractiveWaitsHost) {}

  async read(handle: string): Promise<RuntimeTerminalInteractiveWait | null | undefined> {
    let ptyId: string
    let evidence: TerminalInteractiveWaitEvidence | undefined
    try {
      ptyId = this.host.getPtyId(handle)
      const read = this.host.readEvidence(handle, ptyId)
      // Why not always await: a hook-status probe must start in this tick so concurrent queries share it.
      evidence = read instanceof Promise ? await read : read
    } catch {
      return undefined
    }
    if (!evidence) {
      return undefined
    }
    const { terminal, explicitStatus, promptReason } = evidence
    if (promptReason) {
      return {
        source: 'prompt-text',
        reason: promptReason,
        ...(terminal.waitBlockedAt !== null ? { since: terminal.waitBlockedAt } : {})
      }
    }
    if (terminal.titleStatus === 'permission' && terminal.titleStatusIsLive) {
      return { source: 'title' }
    }
    if (explicitStatus?.status !== 'permission') {
      return evidence.unconfirmed ? undefined : null
    }
    const status = await withTimeout(
      this.probeAgentStatusOncePerPty(handle, ptyId),
      TERMINAL_INTERACTIVE_WAIT_PROBE_TIMEOUT_MS,
      undefined
    )
    if (!status) {
      return undefined
    }
    return status.isRunningAgent && status.status === 'permission'
      ? { source: 'hook', since: explicitStatus.updatedAt }
      : null
  }

  private probeAgentStatusOncePerPty(
    handle: string,
    ptyId: string
  ): Promise<RuntimeTerminalAgentStatus | undefined> {
    const inFlight = this.probesByPtyId.get(ptyId)
    if (inFlight) {
      return inFlight
    }
    const probe = this.host
      .getAgentStatus(handle)
      .catch(() => undefined)
      .finally(() => {
        if (this.probesByPtyId.get(ptyId) === probe) {
          this.probesByPtyId.delete(ptyId)
        }
      })
    this.probesByPtyId.set(ptyId, probe)
    return probe
  }
}
