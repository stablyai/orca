import { DataAccountError } from '#shared/agent-launch/environment/managed-data-account-resume'
import { parseTerminalSpawnDeferral } from '#shared/terminal/pty/admission/spawn-admission-contract'
import { isEquivalentPaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { AgentProviderSessionMetadata } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { agentProviderSessionsEqual } from '../../../../shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'

export type ResumedAgentSession = {
  agent: TuiAgent
  providerSession: AgentProviderSessionMetadata
}

/** One conversation's resume into one pane, from the decision until the hook store covers it. */
export type AgentSessionResumeHold = ResumedAgentSession & {
  paneKey: string
  claimedAt: number
}

/** A row since `since` names this conversation in `paneKey`. */
export function paneRowNamesSessionSince(
  hooks: {
    getAgentRowsForProviderSession(
      agent: string,
      session: AgentProviderSessionMetadata
    ): AgentStatusIpcPayload[]
  },
  session: ResumedAgentSession,
  paneKey: string,
  since: number
): boolean {
  return hooks
    .getAgentRowsForProviderSession(session.agent, session.providerSession)
    .some(
      (row) =>
        isEquivalentPaneKey(row.paneKey, paneKey) &&
        agentProviderSessionsEqual(session.agent, row.providerSession, session.providerSession) &&
        (row.evidenceObservedAt ?? row.receivedAt) >= since
    )
}

/** Unsettled creates have no PTY/release; ptys watch exits; ambiguous requests may have spawned and need retry reconciliation. */
type Hold = AgentSessionResumeHold & {
  exclusive?: boolean
  unsettled: number
  ptys: Map<string, () => void>
  ambiguous: Map<string, number>
}

/** A resumer's share of a hold, settled only from its own create's evidence. */
export type AgentSessionResumeClaim = {
  /** The exact PTY this resumer's create produced; the hold ends once every such PTY exits. */
  bind: (ptyId: string) => void
  /** Releases on proof this share dispatched no claimed agent, or its spawn exited; otherwise held. */
  settleFailure: (dispatched: boolean, error?: unknown) => void
}

/** Claim before awaiting spawn: SSH/in-flight resumes lack hook rows, so hook-only checks could admit two writers. */
export class AgentSessionResumeClaims {
  private readonly holds = new Map<string, Set<Hold>>()
  private stopWatchingReports: (() => void) | null = null

  constructor(
    private readonly lifecycle: {
      /** The hook store now names the session in the hold's pane. */
      reported: (hold: AgentSessionResumeHold) => boolean
      /** Calls `onExit` once the PTY proves exited; returns the unsubscribe. */
      watchExit: (ptyId: string, onExit: () => void) => () => void
      /** Calls `onChange` whenever the hook store's sessions change; returns the unsubscribe. */
      watchReports?: (onChange: () => void) => () => void
    }
  ) {}

  isHeld(session: ResumedAgentSession): boolean {
    return !!this.find(session, false)
  }

  /** Null while another pane holds this session. Retries share a request identity to reconcile lost replies without another spawn. */
  claim(
    session: ResumedAgentSession,
    paneKey: string,
    request?: string,
    exclusive = false
  ): AgentSessionResumeClaim | null {
    const held = this.find(session)
    if (held) {
      // Why: overlapping opens of one pane resume alongside each other (claimSleepRecordForPane).
      if (exclusive || held.exclusive || !isEquivalentPaneKey(held.paneKey, paneKey)) {
        return null
      }
      held.unsettled += 1
      return this.share(held, request)
    }
    const hold: Hold = {
      ...session,
      paneKey,
      claimedAt: Date.now(),
      exclusive,
      unsettled: 1,
      ptys: new Map(),
      ambiguous: new Map()
    }
    const id = session.providerSession.id
    const group = this.holds.get(id) ?? new Set<Hold>()
    group.add(hold)
    this.holds.set(id, group)
    // Transfer ownership to hook reports eagerly, before agent exit removes the row and leaves only a live shell.
    this.stopWatchingReports ??=
      this.lifecycle.watchReports?.(() => {
        for (const group of this.holds.values()) {
          for (const held of group) {
            if (this.reportCoversHold(held)) {
              this.end(held)
            }
          }
        }
      }) ?? null
    return this.share(hold, request)
  }

  holdsPty(ptyId: string): boolean {
    for (const group of this.holds.values()) {
      for (const hold of group) {
        if (hold.ptys.has(ptyId)) {
          return true
        }
      }
    }
    return false
  }

  private find(session: ResumedAgentSession, releaseCovered = true): Hold | undefined {
    for (const hold of this.holds.get(session.providerSession.id) ?? []) {
      if (
        hold.agent !== session.agent ||
        !agentProviderSessionsEqual(hold.agent, hold.providerSession, session.providerSession)
      ) {
        continue
      }
      // Hosts without report notifications release holds on the next claim.
      if (this.reportCoversHold(hold)) {
        if (releaseCovered) {
          this.end(hold)
        }
        continue
      }
      return hold
    }
    return undefined
  }

  private reportCoversHold(hold: Hold): boolean {
    // A pane report cannot account for a second overlapping spawn or a lost reply.
    return hold.unsettled === 0 && hold.ptys.size === 1 && this.lifecycle.reported(hold)
  }

  private end(hold: Hold): void {
    for (const stopWatching of hold.ptys.values()) {
      stopWatching()
    }
    const id = hold.providerSession.id
    const group = this.holds.get(id)
    if (group?.delete(hold) && !group.size) {
      this.holds.delete(id)
    }
    if (this.holds.size === 0) {
      this.stopWatchingReports?.()
      this.stopWatchingReports = null
    }
  }

  private endIfSettled(hold: Hold): void {
    if (hold.unsettled === 0 && hold.ptys.size === 0) {
      this.end(hold)
    }
  }

  private share(hold: Hold, request: string | undefined): AgentSessionResumeClaim {
    let open = true
    return {
      bind: (ptyId) => {
        if (!open) {
          return
        }
        open = false
        hold.unsettled -= 1 + (request ? (hold.ambiguous.get(request) ?? 0) : 0)
        if (request) {
          hold.ambiguous.delete(request)
        }
        // Watch every overlapping spawn: any PTY may still write.
        if (this.holds.get(hold.providerSession.id)?.has(hold) && !hold.ptys.has(ptyId)) {
          hold.ptys.set(ptyId, () => {})
          const stopWatching = this.lifecycle.watchExit(ptyId, () => {
            hold.ptys.get(ptyId)?.()
            hold.ptys.delete(ptyId)
            this.endIfSettled(hold)
          })
          if (hold.ptys.has(ptyId)) {
            hold.ptys.set(ptyId, stopWatching)
          }
        }
      },
      settleFailure: (dispatched, error) => {
        if (!open) {
          return
        }
        // A lost SSH reply can hide a running process. An exact host deferral proves it never started.
        const exitedOrDeferred =
          error instanceof DataAccountError ||
          (error instanceof Error &&
            (error.message === 'agent_session_exited_during_start' ||
              parseTerminalSpawnDeferral(error.message) !== null))
        if (dispatched && !exitedOrDeferred) {
          hold.exclusive = false
          // Held until a retry of the same request binds the create it reconciles, or forever.
          if (request) {
            open = false
            hold.ambiguous.set(request, (hold.ambiguous.get(request) ?? 0) + 1)
          }
          return
        }
        open = false
        hold.unsettled -= 1
        this.endIfSettled(hold)
      }
    }
  }
}
