import { RuntimeCommandCodeCompletion } from './terminal-command-code-completion'

import type {
  RuntimePtyTitleTrackerEntry,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'
import { createBobApprovalPromptDetector } from '../../../../shared/bob-approval-prompt'

import {
  OSC7_PREFIX,
  extractLastOsc7Uri,
  extractOscScanTail,
  osc7ScanTailMayContinue
} from '../../../daemon/emulation/osc7-uri-extraction'
import { createTrailingMarkerPrefixFinder } from '../../../../shared/terminal/output/trailing-marker-prefix'
import { parseFileUriPathParts } from '../../../daemon/emulation/osc7-file-uri'
import { extractUncShareHost } from '../../../../shared/file-access/unc-host'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import { isWindowsAbsolutePathLike } from '../../../../shared/file-access/cross-platform-path'
import type { ProcessedAgentStatusChunk } from '../../../../shared/agent-status/transport/agent-status-osc'
import { mapExplicitAgentStateToRuntimeTerminalStatus } from '../../workspaces/process-listing/runtime-worktree-status-projection'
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
const findOsc7PrefixCarry = createTrailingMarkerPrefixFinder(OSC7_PREFIX)

export abstract class OrcaRuntimeWithCreateTerminalSideEffectCommandCodeDetector extends RuntimeCommandCodeCompletion {
  /** Each live OSC 7501 program's latest row payload; renewed while its PTY keeps a live facet. */
  private readonly liveProgramStatusPayloadByPtyId = new Map<
    string,
    { payload: ParsedAgentStatusPayload; trackedAt: number }
  >()
  private programStatusLeaseTimer: ReturnType<typeof setInterval> | null = null

  // Why not a 'command-code-*' style side-effect fact: Bob's approval is a real agent-status
  // transition (it must reach `orca worktree ps`, mobile, and the dashboard, none of which
  // consume pty:sideEffect facts), so it rides the same channel OSC hooks use, landing in the
  // one host-owned agent-status store every reader subscribes to. Not gated on
  // terminalSideEffectConsumerAvailable, unlike commandCodeDetector: that flag means "a renderer
  // wants pty:sideEffect facts", which headless `orca serve` never has, but the attention row and
  // its notification must still work with no window attached.
  protected createTerminalSideEffectBobApprovalDetector(
    ptyId: string
  ): NonNullable<RuntimePtyTitleTrackerEntry['bobApprovalDetector']> {
    return createBobApprovalPromptDetector({
      startupCommand: this.terminalSpawnCommandsByPtyId.get(ptyId) ?? null
    })
  }

  /** Input written to a PTY from any client; only input can close a Bob approval modal. */
  notePtyInput(ptyId: string): void {
    this.ptyTitleTrackersByPtyId.get(ptyId)?.bobApprovalDetector?.observeInput()
  }

  protected emitBobApprovalWaiting(ptyId: string): void {
    this.emitTerminalAgentStatusEvents(ptyId, {
      cleanData: '',
      lastPayloadCleanOffset: null,
      payloads: [{ state: 'waiting', prompt: '', agentType: 'bob' }]
    })
  }

  protected extractLastOsc7CwdForPty(
    ptyId: string,
    data: string
  ): { path: string; hostname: string } | null {
    let previousTail = this.osc7ScanTailByPtyId.get(ptyId)
    if (previousTail && !osc7ScanTailMayContinue(previousTail, data)) {
      // A dead introducer fragment holds no report; drop it so this chunk keeps the fast path.
      this.osc7ScanTailByPtyId.delete(ptyId)
      previousTail = undefined
    }
    if (!previousTail && !data.includes(OSC7_PREFIX)) {
      // Carry a split introducer so the next chunk can complete the report.
      const prefixFragment = findOsc7PrefixCarry(data)
      if (prefixFragment) {
        this.osc7ScanTailByPtyId.set(ptyId, prefixFragment)
      }
      return null
    }
    const input = `${previousTail ?? ''}${data}`
    const scanTail = extractOscScanTail(input, 4096)
    if (scanTail.length > 0) {
      this.osc7ScanTailByPtyId.set(ptyId, scanTail)
    } else {
      this.osc7ScanTailByPtyId.delete(ptyId)
    }
    const uri = extractLastOsc7Uri(input)
    const pty = this.ptysById.get(ptyId)
    const pathFlavor = this.pathFlavorForPty(pty)
    const worktreePath = pty?.worktreeId
      ? splitWorktreeIdForFilesystem(pty.worktreeId)?.worktreePath
      : undefined
    return uri
      ? parseFileUriPathParts(uri, {
          pathFlavor,
          remotePosixAuthority: !!pty?.connectionId && pathFlavor !== 'win32',
          wslDistro: pty?.connectionId
            ? undefined
            : (this.wslDistroByPtyId.get(ptyId) ?? pty?.wslDistro ?? undefined),
          uncHost: worktreePath ? extractUncShareHost(worktreePath) : undefined
        })
      : null
  }

  protected recordOsc7MetadataForPty(
    ptyId: string,
    data: string
  ): { cwd: string | null; cwdChanged: boolean } {
    const osc7 = this.extractLastOsc7CwdForPty(ptyId, data)
    const cwd = osc7?.path ?? null
    const cwdChanged =
      cwd !== null && cwd.trim().length > 0 && this.terminalCwdByPtyId.get(ptyId) !== cwd
    if (cwdChanged) {
      this.terminalCwdByPtyId.set(ptyId, cwd)
    }
    if (osc7) {
      if (osc7.hostname) {
        this.terminalFileUriHostnameByPtyId.set(ptyId, osc7.hostname)
      } else {
        this.terminalFileUriHostnameByPtyId.delete(ptyId)
      }
    }
    return { cwd, cwdChanged }
  }

  protected pathFlavorForPty(pty?: RuntimePtyWorktreeRecord | null): 'posix' | 'win32' {
    if (!pty?.connectionId) {
      return process.platform === 'win32' ? 'win32' : 'posix'
    }
    const worktreePath = splitWorktreeIdForFilesystem(pty.worktreeId)?.worktreePath
    return worktreePath && isWindowsAbsolutePathLike(worktreePath) ? 'win32' : 'posix'
  }

  protected emitTerminalAgentStatusEvents(
    ptyId: string,
    chunk: Pick<ProcessedAgentStatusChunk, 'payloads'> & Partial<ProcessedAgentStatusChunk>,
    provenance?:
      | { origin: 'process'; yieldsToHookSince: number }
      | { renewsProgramStatusLease: true }
      | { lapsesProgramStatusChildHold: true },
    /** False for rows projected from the screen: they are not the agent's own prompt state. */
    recordsPromptLifecycle = true
  ): void {
    const facet = chunk.programStatusFacet
    if (chunk.payloads.length === 0 && facet === undefined) {
      return
    }
    if (facet !== undefined) {
      if (facet && !programStatusStateOutlivesProgram(facet.state)) {
        this.liveProgramStatusFacetPtyIds.add(ptyId)
      } else {
        this.liveProgramStatusFacetPtyIds.delete(ptyId)
      }
    }
    const targets = this.resolveTerminalAgentStatusTargets(ptyId)
    // Why before the payloads: each row this chunk publishes must already carry the program's
    // latest report, or a reader acting between the two (the 133;D drop) sees a stale facet.
    if (facet !== undefined && this.onTerminalProgramStatusFacet) {
      for (const target of targets) {
        try {
          this.onTerminalProgramStatusFacet({ ptyId, paneKey: target.paneKey, facet })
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
        this.trackProgramStatusLease(ptyId, payload)
      }
      // Why not gated on a listener: the prompt lifecycle is main's own state, read by
      // terminal waits that run with no status consumer attached.
      if (recordsPromptLifecycle) {
        this.recordAgentPromptLifecycleState(
          ptyId,
          mapExplicitAgentStateToRuntimeTerminalStatus(payload.state)
        )
      }
      for (const target of targets) {
        if (!this.onTerminalAgentStatus) {
          continue
        }
        try {
          this.onTerminalAgentStatus({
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

  private trackProgramStatusLease(ptyId: string, payload: ParsedAgentStatusPayload): void {
    if (payload.state === 'done') {
      this.liveProgramStatusPayloadByPtyId.delete(ptyId)
      return
    }
    this.liveProgramStatusPayloadByPtyId.set(ptyId, { payload, trackedAt: Date.now() })
    if (this.programStatusLeaseTimer === null) {
      this.programStatusLeaseTimer = setInterval(
        () => this.renewProgramStatusLeases(),
        PROGRAM_STATUS_LEASE_RENEWAL_MS
      )
      this.programStatusLeaseTimer.unref?.()
    }
  }

  private renewProgramStatusLeases(): void {
    for (const [ptyId, { payload, trackedAt }] of this.liveProgramStatusPayloadByPtyId) {
      if (!this.ptysById.has(ptyId)) {
        this.liveProgramStatusPayloadByPtyId.delete(ptyId)
        continue
      }
      // A child-held row outlives its done root's facet until children report or the hold lapses.
      if (isAgentStatusHeldOpenByChildWork(payload)) {
        if (
          this.intentionalPtyStops
            .claimExit(ptyId, this.ptysById.get(ptyId)?.incarnationId)
            .includes('reversible')
        ) {
          continue
        }
        const lapsed = lapsedProgramStatusChildHold(
          payload,
          trackedAt,
          Date.now(),
          PROGRAM_STATUS_CHILD_HOLD_LAPSE_MS
        )
        if (lapsed) {
          this.emitTerminalAgentStatusEvents(
            ptyId,
            { payloads: [lapsed], programStatusPayloads: new Set([lapsed]) },
            { lapsesProgramStatusChildHold: true }
          )
        }
        continue
      }
      // The live facet set is the authority on whether the program still runs.
      if (!this.liveProgramStatusFacetPtyIds.has(ptyId)) {
        this.liveProgramStatusPayloadByPtyId.delete(ptyId)
        continue
      }
      this.emitTerminalAgentStatusEvents(
        ptyId,
        { payloads: [payload], programStatusPayloads: new Set([payload]) },
        { renewsProgramStatusLease: true }
      )
    }
    if (this.liveProgramStatusPayloadByPtyId.size === 0 && this.programStatusLeaseTimer) {
      clearInterval(this.programStatusLeaseTimer)
      this.programStatusLeaseTimer = null
    }
  }

  override notePtyDataGap(ptyId: string, droppedChars = 0): void {
    super.notePtyDataGap(ptyId, droppedChars)
    // The gap may hold the program's end, and the fresh parser no longer knows its records.
    const entry = this.ptyTitleTrackersByPtyId.get(ptyId)
    if (entry && entry.programActivity !== null) {
      entry.tracker.endProgramActivity()
    }
    this.clearLiveProgramStatusFacet(ptyId)
  }

  /** The PTY's program ended: drop its live facet (done/error stay). Call while its panes resolve. */
  protected clearLiveProgramStatusFacet(ptyId: string): void {
    if (this.liveProgramStatusFacetPtyIds.has(ptyId)) {
      this.emitTerminalAgentStatusEvents(ptyId, { payloads: [], programStatusFacet: null })
    }
  }
}
