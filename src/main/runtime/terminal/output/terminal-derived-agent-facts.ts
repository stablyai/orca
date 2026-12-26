import type {
  RuntimeTerminalAgentStatusEvent,
  RuntimeTerminalProgramStatusFacetEvent
} from './terminal-agent-status-events'
import type { TerminalAgentStatusTarget } from './terminal-pane-attribution'
import type { AgentStatus } from '../../../../shared/agent-status/title/agent-title-core'
import type { ProcessedAgentStatusChunk } from '../../../../shared/agent-status/transport/agent-status-osc'
import { mapExplicitAgentStateToRuntimeTerminalStatus } from '../../workspaces/process-listing/runtime-worktree-status-projection'
import type { ProgramResumeChange } from '../../../../shared/program-resume/command'
import { programStatusStateOutlivesProgram } from '../../../../shared/program-status/protocol'
import type { ParsedAgentStatusPayload } from '../../../../shared/agent-status/contracts/agent-status-types'
import { isAgentStatusHeldOpenByChildWork } from '../../../../shared/agent-status/lifecycle/agent-lead-status-fold'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../shared/agent-status/contracts/agent-status-freshness'
import { lapsedProgramStatusChildHold } from '../../../../shared/program-status/agent-status-projector'
import { createOsc133CommandFinishedScanner } from '../../../../shared/terminal/output/terminal-osc133-command-finished'

// Why: programs report only changes, so a long `working` renews its row inside AGENT_STATUS_STALE_AFTER_MS.
const PROGRAM_STATUS_LEASE_RENEWAL_MS = 10 * 60 * 1000
// Why: the last renewal tick before the row would decay settles an unrefreshed child hold.
// A Pi hook row still listing live children outranks this settle (see programStatusHookYieldEndsAt).
const PROGRAM_STATUS_CHILD_HOLD_LAPSE_MS =
  AGENT_STATUS_STALE_AFTER_MS - PROGRAM_STATUS_LEASE_RENEWAL_MS

export type TerminalAgentStatusPublisherHost = {
  hasPty(ptyId: string): boolean
  targetsOf(ptyId: string): TerminalAgentStatusTarget[]
  isStoppedReversibly(ptyId: string): boolean
  recordPromptLifecycle(ptyId: string, status: AgentStatus | null): void
  statusListener(): ((event: RuntimeTerminalAgentStatusEvent) => void) | null
  facetListener(): ((event: RuntimeTerminalProgramStatusFacetEvent) => void) | null
  resumeListener(): ((paneKey: string, change: ProgramResumeChange) => void) | null
}

/** Tells the status rows what a terminal's in-band reports say, and renews the ones still standing. */
export class TerminalAgentStatusPublisher {
  // PTYs whose last OSC 7501 facet dies with the program; their exit must clear it.
  private readonly liveFacetPtyIds = new Set<string>()
  /** Each live OSC 7501 program's latest row payload; renewed while its PTY keeps a live facet. */
  private readonly livePayloads = new Map<
    string,
    { payload: ParsedAgentStatusPayload; trackedAt: number }
  >()
  private leaseTimer: ReturnType<typeof setInterval> | null = null
  // A reattach resends the OSC 7577 command before its pane registers.
  private readonly undeliveredResumes = new Map<string, ProgramResumeChange>()

  constructor(private readonly host: TerminalAgentStatusPublisherHost) {}

  /** The daemon verified this command; the hook server decides whether its pane needs it. */
  noteProgramResume(ptyId: string, change: ProgramResumeChange): void {
    this.undeliveredResumes.set(ptyId, change)
    this.deliverProgramResume(ptyId)
  }

  private deliverProgramResume(ptyId: string): void {
    const change = this.undeliveredResumes.get(ptyId)
    const targets = change === undefined ? [] : this.host.targetsOf(ptyId)
    if (change === undefined || targets.length === 0) {
      return
    }
    this.undeliveredResumes.delete(ptyId)
    for (const { paneKey } of targets) {
      this.host.resumeListener()?.(paneKey, change)
    }
  }

  publish(
    ptyId: string,
    chunk: Pick<ProcessedAgentStatusChunk, 'payloads'> & Partial<ProcessedAgentStatusChunk>,
    provenance?:
      | { origin: 'process'; yieldsToHookSince: number }
      | { renewsProgramStatusLease: true }
      | { lapsesProgramStatusChildHold: true },
    /** False for rows projected from the screen: they are not the agent's own prompt state. */
    recordsPromptLifecycle = true
  ): void {
    this.deliverProgramResume(ptyId)
    const facet = chunk.programStatusFacet
    if (chunk.payloads.length === 0 && facet === undefined) {
      return
    }
    if (facet !== undefined) {
      if (facet && !programStatusStateOutlivesProgram(facet.state)) {
        this.liveFacetPtyIds.add(ptyId)
      } else {
        this.liveFacetPtyIds.delete(ptyId)
      }
    }
    const targets = this.host.targetsOf(ptyId)
    const onFacet = this.host.facetListener()
    // Why before the payloads: each row this chunk publishes must already carry the program's
    // latest report, or a reader acting between the two (the 133;D drop) sees a stale facet.
    if (facet !== undefined && onFacet) {
      for (const target of targets) {
        try {
          onFacet({ ptyId, paneKey: target.paneKey, facet })
        } catch (err) {
          console.error('[runtime] terminal program status listener threw', {
            ptyId,
            paneKey: target.paneKey,
            err
          })
        }
      }
    }
    // The finish mark's own scan (the daemon's runs ahead of these bytes) has retired the pane by
    // now; a report the ended program wrote before the mark must not revive it.
    const commandFinishedAt =
      chunk.programStatusPayloads && chunk.cleanData?.includes('\x1b]133;D')
        ? createOsc133CommandFinishedScanner(() => {}).scan(chunk.cleanData)
        : -1
    for (const [index, payload] of chunk.payloads.entries()) {
      if (chunk.programStatusPayloads?.has(payload)) {
        this.trackLease(ptyId, payload)
      }
      // Why not gated on a listener: the prompt lifecycle is main's own state, read by
      // terminal waits that run with no status consumer attached.
      if (recordsPromptLifecycle) {
        this.host.recordPromptLifecycle(
          ptyId,
          mapExplicitAgentStateToRuntimeTerminalStatus(payload.state)
        )
      }
      for (const target of targets) {
        const onStatus = this.host.statusListener()
        if (!onStatus) {
          continue
        }
        try {
          onStatus({
            ptyId,
            ...target,
            payload,
            ...provenance,
            ...(chunk.programStatusPayloads?.has(payload) ? { fromProgramStatus: true } : {}),
            ...(chunk.programStatusRowRemovals?.has(payload)
              ? { removesProgramStatusRow: true }
              : {}),
            ...(chunk.programStatusEndProjections?.has(payload) ||
            (chunk.payloadCleanOffsets?.[index] ?? Infinity) <= commandFinishedAt
              ? { fromEndedProgram: true }
              : {})
          })
        } catch (err) {
          console.error('[runtime] terminal agent status listener threw', {
            ptyId,
            paneKey: target.paneKey,
            state: payload.state,
            agentType: payload.agentType,
            err
          })
        }
      }
    }
  }

  private trackLease(ptyId: string, payload: ParsedAgentStatusPayload): void {
    if (payload.state === 'done') {
      this.livePayloads.delete(ptyId)
      return
    }
    this.livePayloads.set(ptyId, { payload, trackedAt: Date.now() })
    if (this.leaseTimer === null) {
      this.leaseTimer = setInterval(() => this.renewLeases(), PROGRAM_STATUS_LEASE_RENEWAL_MS)
      this.leaseTimer.unref?.()
    }
  }

  private renewLeases(): void {
    for (const [ptyId, { payload, trackedAt }] of this.livePayloads) {
      if (!this.host.hasPty(ptyId)) {
        this.livePayloads.delete(ptyId)
        continue
      }
      // A child-held row outlives its done root's facet until children report or the hold lapses.
      if (isAgentStatusHeldOpenByChildWork(payload)) {
        if (this.host.isStoppedReversibly(ptyId)) {
          continue
        }
        const lapsed = lapsedProgramStatusChildHold(
          payload,
          trackedAt,
          Date.now(),
          PROGRAM_STATUS_CHILD_HOLD_LAPSE_MS
        )
        if (lapsed) {
          this.publish(
            ptyId,
            { payloads: [lapsed], programStatusPayloads: new Set([lapsed]) },
            { lapsesProgramStatusChildHold: true }
          )
        }
        continue
      }
      // The live facet set is the authority on whether the program still runs.
      if (!this.liveFacetPtyIds.has(ptyId)) {
        this.livePayloads.delete(ptyId)
        continue
      }
      this.publish(
        ptyId,
        { payloads: [payload], programStatusPayloads: new Set([payload]) },
        { renewsProgramStatusLease: true }
      )
    }
    if (this.livePayloads.size === 0 && this.leaseTimer) {
      clearInterval(this.leaseTimer)
      this.leaseTimer = null
    }
  }

  /** The PTY's program ended: drop its live facet (done/error stay). Call while its panes resolve. */
  clearLiveFacet(ptyId: string): void {
    if (this.liveFacetPtyIds.has(ptyId)) {
      this.publish(ptyId, { payloads: [], programStatusFacet: null })
    }
  }

  forgetLiveFacet(ptyId: string): void {
    this.undeliveredResumes.delete(ptyId)
    this.liveFacetPtyIds.delete(ptyId)
  }
}
