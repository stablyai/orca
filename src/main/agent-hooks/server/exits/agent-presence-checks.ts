import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import {
  type AgentProcessVerdict,
  isSameAgentProcess
} from '#shared/agent-status/process/agent-process-presence'
import { probeAgentProcessPresence } from '#shared/agent-status/process/agent-process-presence-probe'
import type { ClaudePaneContinuations } from '../claude/claude-pane-continuations'
import type { AgentStatusApplier } from '../ingest/agent-status-applier'
import { PaneHolds } from '../panes/pane-holds'
import type { PaneKeyAliases } from '../panes/pane-key-aliases'
import type { CliWriterObservation } from '../rows/cli-writer-observation'
import { cliWriterTopology } from '../rows/cli-writer-topology'
import type { HookStatusRows } from '../rows/hook-status-rows'
import type { HookServerRun } from '../transport/hook-server-run'
import type { AgentExits } from './agent-exits'
import type { CommandMarkProofs } from './command-mark-proofs'
import type { EndedAgentReconciliation } from './ended-agent-reconciliation'
import { readHostAgentProcess } from './windows-hook-agent-process'

/** The check running for each row; one from an earlier run answers nobody. */
type RowChecks = WeakMap<
  AgentHookEventPayload,
  { run: string; promise: Promise<AgentProcessVerdict | null> }
>

/** Asks this host whether a pane's agent process still runs, once per row at a time. */
export class AgentPresenceChecks {
  private readonly continuationChecks: RowChecks = new WeakMap()
  private readonly processChecks: RowChecks = new WeakMap()
  // A live sender means the owner's exit cannot establish pane exit.
  private readonly ownerChallengesByLiveSender = new PaneHolds()

  constructor(
    private readonly parts: {
      rows: Pick<HookStatusRows, 'get'>
      aliases: Pick<PaneKeyAliases, 'resolve'>
      run: Pick<HookServerRun, 'key' | 'fence'>
      continuations: Pick<ClaudePaneContinuations, 'follow'>
      reconciliation: Pick<EndedAgentReconciliation, 'reconcile'>
      commandMarks: Pick<CommandMarkProofs, 'settled'>
      exits: Pick<AgentExits, 'of' | 'forget'>
      /** A hook that challenged the pane's owner is still undecided. */
      ownerUndecided: (paneKey: string) => boolean
      apply: AgentStatusApplier['apply']
    }
  ) {}

  /** Follows a Claude that continued as another session first, then probes the row's process. */
  check(paneKey: string): Promise<AgentProcessVerdict | null> {
    const resolved = this.parts.aliases.resolve(paneKey)
    const row = this.parts.rows.get(resolved)
    if (!row) {
      return Promise.resolve(null)
    }
    const run = this.parts.run.key
    const current = this.parts.run.fence()
    const pending = this.continuationChecks.get(row)
    if (pending?.run === run) {
      return pending.promise
    }
    const promise = this.parts.continuations
      .follow(resolved, current)
      .then(() => {
        if (!current()) {
          return null
        }
        return this.probeProcess(resolved)
      })
      .finally(() => {
        if (this.continuationChecks.get(row)?.promise === promise) {
          this.continuationChecks.delete(row)
        }
      })
    this.continuationChecks.set(row, { run, promise })
    return promise
  }

  private probeProcess(resolved: string): Promise<AgentProcessVerdict | null> {
    const row = this.parts.rows.get(resolved)
    if (!row?.agentPresence?.process || row.agentPresence.ended) {
      return Promise.resolve(null)
    }
    if (row.connectionId !== null) {
      return Promise.resolve('unverifiable')
    }
    const run = this.parts.run.key
    const current = this.parts.run.fence()
    const pending = this.processChecks.get(row)
    if (pending?.run === run) {
      return pending.promise
    }
    const presence = row.agentPresence
    let suspended: boolean | undefined
    const check = probeAgentProcessPresence(
      presence.process,
      readHostAgentProcess,
      undefined,
      (observed) => {
        suspended = observed
      }
    )
      .then((verdict) => {
        if (!current() || this.parts.rows.get(resolved) !== row || row.agentPresence !== presence) {
          return 'unverifiable' as const
        }
        if (verdict === 'exited') {
          this.parts.reconciliation.reconcile([resolved], {
            preserveResumeIdentity: true,
            endedPresence: { ...presence, ended: true }
          })
          if (this.ownerChallengesByLiveSender.has(resolved)) {
            this.parts.exits.forget(resolved)
          }
        } else if ((suspended === true) !== (presence.suspended === true)) {
          const { suspended: _suspended, ...unsuspended } = presence
          this.parts.apply({
            ...row,
            isReplay: undefined,
            hookEventName: undefined,
            hasExplicitPrompt: undefined,
            agentPresence: suspended ? { ...unsuspended, suspended: true } : unsuspended
          })
        }
        return verdict
      })
      .finally(() => {
        if (this.processChecks.get(row)?.promise === check) {
          this.processChecks.delete(row)
        }
      })
    this.processChecks.set(row, { run, promise: check })
    return check
  }

  /** A hook proves its sender alive; only another process can challenge the owner. */
  checkAfterHook(event: AgentHookEventPayload, row: AgentHookEventPayload): void {
    const sender = event.agentPresence?.process
    const owner = row.agentPresence
    if (sender && owner?.process && !owner.ended && !isSameAgentProcess(sender, owner.process)) {
      const paneKey = this.parts.aliases.resolve(row.paneKey)
      const release = this.ownerChallengesByLiveSender.hold(paneKey)
      void this.check(paneKey).finally(release)
    }
  }

  /** Include retained exits proven at or after `exitedSince`. */
  async checkSince(paneKey: string, exitedSince: number): Promise<AgentProcessVerdict | null> {
    // A quit whose shell-alone proof is still running must be read as that proof decides.
    await this.parts.commandMarks.settled(this.parts.aliases.resolve(paneKey))
    const verdict = await this.check(paneKey)
    // A replaced owner's probe result counts only if its exit was retained.
    if (verdict !== null && verdict !== 'exited') {
      return verdict
    }
    // Why: a hook still deciding whether it succeeds the owner may yet occupy the pane; its
    // admission forgets the exit, its refusal leaves the exit to answer.
    if (this.parts.ownerUndecided(this.parts.aliases.resolve(paneKey))) {
      return 'unverifiable'
    }
    const exit = this.parts.exits.of(paneKey)
    return exit !== undefined && exit.at >= exitedSince ? 'exited' : null
  }

  /** Pin inspection to this row so a replacement owner cannot become its subject. */
  readCliWriterObservation(expected: AgentStatusIpcPayload): CliWriterObservation | null {
    const resolved = this.parts.aliases.resolve(expected.paneKey)
    const row = this.parts.rows.get(resolved)
    if (
      !row ||
      row.connectionId !== null ||
      row.worktreeId !== expected.worktreeId ||
      row.providerSession?.id !== expected.providerSession?.id ||
      row.payload.agentType !== expected.agentType ||
      !('receivedAt' in row) ||
      row.receivedAt !== expected.receivedAt
    ) {
      return null
    }
    const sameRun = this.parts.run.fence()
    const presence = row.agentPresence
    return {
      current: () =>
        sameRun() && this.parts.rows.get(resolved) === row && row.agentPresence === presence,
      // An agent that reported its own end holds nothing, even while its process winds down.
      presence: () =>
        presence?.ended
          ? Promise.resolve('exited')
          : row.attachedFrom
            ? // The daemon runs the job for as long as a client shows it.
              Promise.resolve('live')
            : presence?.process
              ? probeAgentProcessPresence(presence.process, readHostAgentProcess)
              : Promise.resolve(null),
      topology: cliWriterTopology(row)
    }
  }

  /** Whether the pane's agent can take typed input now: its process runs and isn't stopped by job
   *  control (Ctrl-Z, then another program in front). A silent idle mod proves neither. */
  async acceptsInput(paneKey: string): Promise<boolean> {
    if ((await this.check(paneKey)) === 'exited') {
      return false
    }
    const row = this.parts.rows.get(this.parts.aliases.resolve(paneKey))
    return row?.agentPresence?.suspended !== true && row?.agentPresence?.ended !== true
  }
}
