import { resolveCompatibleAgentTypeForOwner } from '#shared/agent-status/title/agent-title-owner'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import { createPaneForegroundProcessReader } from './pane-foreground-process-reader'
import {
  confirmDiscoveredAgentForRouting,
  publishRecognizedForegroundAgent,
  recognizeForegroundRead,
  settleUnrecognizedForegroundRead,
  shouldRetryUnrecognizedForegroundRead
} from './pane-foreground-read-settlement'
import { FOREGROUND_COMMAND_READS } from '#shared/terminal/pty/foreground/foreground-command-settle'
import type {
  ForegroundReadReason,
  PaneForegroundAgentTracker,
  PaneForegroundAgentTrackerDeps
} from './pane-foreground-agent-tracker-contract'

const VISIBLE_PTY_SETTLE_MS = 350

/** Read foreground identity at command boundaries; confirm 133;D before clearing known agents because nested shells can leak that marker. */
export function createPaneForegroundAgentTracker(
  deps: PaneForegroundAgentTrackerDeps
): PaneForegroundAgentTracker {
  let disposed = false
  let readTimer: ReturnType<typeof setTimeout> | null = null
  let scheduledReadReason: ForegroundReadReason | null = null
  let activeReadReason: ForegroundReadReason | null = null
  let readGeneration = 0
  // Nested agent shells leak 133;D onto the main PTY; confirm foreground before treating it as prompt return.
  let hasForegroundAgentEvidence = false
  // Latch launch/hook evidence through confirmation so cleanup cannot disarm the bounded retry ladder.
  let hasKnownAgentEvidence = false
  let hasAgentExpectation = false
  let expectedCommandAgent: TerminalAgent | undefined
  // Preserved across discovery retries and nested 133;D replacement reads until settled or superseded.
  let hasDiscoveredAgentRoutingExpectation = false
  let startupSampled = false
  const readProcess = createPaneForegroundProcessReader(deps)
  const clearAgentExpectation = (): void => {
    hasAgentExpectation = false
    expectedCommandAgent = undefined
    hasDiscoveredAgentRoutingExpectation = false
  }
  const clearAgentEvidence = (): void => {
    hasForegroundAgentEvidence = false
    hasKnownAgentEvidence = false
    clearAgentExpectation()
  }

  const trackablePtyId = (): string | null => {
    const ptyId = deps.getPtyId()
    return ptyId && deps.isTrackablePtyId(ptyId) ? ptyId : null
  }

  const cancelPendingRead = (): void => {
    readGeneration += 1
    if (readTimer !== null) {
      clearTimeout(readTimer)
      readTimer = null
    }
    scheduledReadReason = null
    activeReadReason = null
  }

  const scheduleRead = (
    delayMs: number,
    retryIndex: number,
    reason: ForegroundReadReason
  ): void => {
    const generation = readGeneration
    scheduledReadReason = reason
    readTimer = setTimeout(() => {
      readTimer = null
      scheduledReadReason = null
      activeReadReason = reason
      void readForeground(generation, retryIndex, reason).finally(() => {
        if (generation === readGeneration && activeReadReason === reason) {
          activeReadReason = null
        }
      })
    }, delayMs)
  }

  const hasPendingRead = (): boolean => scheduledReadReason !== null || activeReadReason !== null
  const hasCommandReadInFlight = (): boolean =>
    scheduledReadReason === 'command' ||
    activeReadReason === 'command' ||
    scheduledReadReason === 'command-finished' ||
    activeReadReason === 'command-finished'

  // Release retained capabilities when a read ends; superseded reads delegate settlement to their successor.
  const releaseRetainedCapability = (hadReadInFlight: boolean): void => {
    if (hadReadInFlight) {
      deps.onVisibleForegroundSettled('inconclusive')
    }
  }

  const settleAbortedRead = (generation: number): void => {
    if (!disposed && generation === readGeneration) {
      hasDiscoveredAgentRoutingExpectation = false
      deps.onVisibleForegroundSettled('inconclusive')
    }
  }

  async function readForeground(
    generation: number,
    retryIndex: number,
    reason: ForegroundReadReason
  ): Promise<void> {
    const ptyId = trackablePtyId()
    if (disposed || generation !== readGeneration || !ptyId) {
      settleAbortedRead(generation)
      return
    }
    const requiresRoutingConfirmation =
      reason === 'command-finished' ||
      hasForegroundAgentEvidence ||
      hasKnownAgentEvidence ||
      hasAgentExpectation ||
      hasDiscoveredAgentRoutingExpectation
    const read = await readProcess(ptyId, requiresRoutingConfirmation)
    const { processName, remoteEvidenceVerdict, expectedIncarnationId, remote } = read
    const isFenced = (readRemote: boolean, readIncarnationId: string | null): boolean =>
      disposed ||
      generation !== readGeneration ||
      trackablePtyId() !== ptyId ||
      (readRemote && deps.getExpectedIncarnationId() !== readIncarnationId)
    // Fence pending inspection so an old PTY cannot publish identity into its replacement.
    if (isFenced(remote, expectedIncarnationId)) {
      settleAbortedRead(generation)
      return
    }
    if (read.observedForegroundProcess !== null || remoteEvidenceVerdict !== 'unverifiable') {
      deps.onForegroundProcessObserved(read.observedForegroundProcess)
    }
    const recognized = recognizeForegroundRead(processName, remoteEvidenceVerdict)
    const retryDelay = FOREGROUND_COMMAND_READS.retryDelaysMs[retryIndex]
    if (recognized) {
      if (
        !requiresRoutingConfirmation &&
        !remote &&
        deps.needsRoutingConfirmationForAgent(recognized.agent)
      ) {
        hasDiscoveredAgentRoutingExpectation = true
        await confirmDiscoveredAgentForRouting({
          ptyId,
          reason,
          recognized,
          retryDelay,
          readProcess,
          isFenced,
          settleAborted: () => settleAbortedRead(generation),
          scheduleRetry: (delayMs) => {
            hasAgentExpectation = true
            expectedCommandAgent = recognized.agent
            scheduleRead(delayMs, retryIndex + 1, reason)
          },
          markForegroundAgent: () => {
            hasForegroundAgentEvidence = true
            clearAgentExpectation()
          },
          clearAgentExpectation,
          deps
        })
        return
      }
      hasForegroundAgentEvidence = true
      clearAgentExpectation()
      publishRecognizedForegroundAgent({
        recognized,
        reason,
        remote,
        routingTrusted: requiresRoutingConfirmation,
        deps
      })
      return
    }
    const expectedAgent =
      expectedCommandAgent ??
      deps.getPublishedEntry?.()?.agent ??
      deps.getKnownAgentIdentity?.() ??
      undefined
    // 133;D cancels pending reads, so a surviving command read’s shell is nested and cannot prove prompt return.
    if (
      shouldRetryUnrecognizedForegroundRead({
        retryDelay,
        reason,
        processName,
        expectedAgent,
        hasConfirmationExpectation:
          hasForegroundAgentEvidence ||
          hasKnownAgentEvidence ||
          hasAgentExpectation ||
          hasDiscoveredAgentRoutingExpectation
      })
    ) {
      // Bound retries across PowerShell-to-WMIC enrichment, which may initially hide a live agent.
      scheduleRead(retryDelay!, retryIndex + 1, reason)
      return
    }
    settleUnrecognizedForegroundRead({
      reason,
      processName,
      remoteEvidenceVerdict,
      hasPriorAgentEvidence: hasForegroundAgentEvidence || hasKnownAgentEvidence,
      hadRoutingConfirmationExpectation: hasDiscoveredAgentRoutingExpectation,
      expectedAgent,
      clearAgentEvidence,
      clearAgentExpectation,
      deps
    })
  }

  return {
    // A higher-authority command read still promises confirmation when visibility schedules nothing.
    hasReadInFlight(): boolean {
      return hasPendingRead()
    },
    onVisiblePtyBound(expectsAgent = false) {
      // Lower-authority visibility recovery must not cancel command-boundary reads that own the exit decision.
      if (hasCommandReadInFlight()) {
        return false
      }
      const hadReadBeforeVisibleBind = hasPendingRead()
      cancelPendingRead()
      hasDiscoveredAgentRoutingExpectation = false
      if (!trackablePtyId()) {
        releaseRetainedCapability(hadReadBeforeVisibleBind)
        return false
      }
      if (expectsAgent || deps.hasKnownAgentIdentity()) {
        hasKnownAgentEvidence = true
      }
      // Restore/manual panes may already run an agent without a command-start event to seed identity.
      scheduleRead(VISIBLE_PTY_SETTLE_MS, 0, 'visible-pty')
      return true
    },
    onCommandStarted(expectedAgent = null) {
      startupSampled = false
      const hadReadBeforeCommandStart = hasPendingRead()
      cancelPendingRead()
      const ptyId = trackablePtyId()
      if (!ptyId) {
        releaseRetainedCapability(hadReadBeforeCommandStart)
        return
      }
      const alreadyHasKnownIdentity = deps.hasKnownAgentIdentity()
      hasAgentExpectation = expectedAgent !== null
      expectedCommandAgent = expectedAgent ?? undefined
      hasDiscoveredAgentRoutingExpectation = false
      if (alreadyHasKnownIdentity) {
        hasKnownAgentEvidence = true
      }
      // New commands invalidate routing authority; launch/hook expectations and remote markers supply no identity before fresh host evidence.
      if (!deps.isRemotePtyId(ptyId)) {
        deps.publish({ agent: null, shellForeground: false })
      }
      scheduleRead(FOREGROUND_COMMAND_READS.settleMs, 0, 'command')
    },
    onAgentStartupObserved() {
      if (
        disposed ||
        startupSampled ||
        hasForegroundAgentEvidence ||
        hasPendingRead() ||
        !trackablePtyId()
      ) {
        return
      }
      // A late startup title requests one bounded confirmation; it never supplies identity.
      startupSampled = true
      cancelPendingRead()
      hasAgentExpectation = true
      scheduleRead(FOREGROUND_COMMAND_READS.settleMs, 0, 'command')
    },
    onCommandFinished() {
      startupSampled = false
      if (deps.hasKnownAgentIdentity()) {
        hasKnownAgentEvidence = true
      }
      // Any identity read cancelled by rapid 133;C→D needs reconfirmation; trusting D could latch shell state and permanently hide a reattached agent.
      const hadReadBeforeCommandFinish = hasPendingRead()
      cancelPendingRead()
      if (!trackablePtyId()) {
        hasDiscoveredAgentRoutingExpectation = false
        releaseRetainedCapability(hadReadBeforeCommandFinish)
        return false
      }
      const ptyId = trackablePtyId()!
      // Trust D without an RPC only with no prior agent evidence, launch/hook identity or racing identity read.
      if (
        !hasForegroundAgentEvidence &&
        !hasKnownAgentEvidence &&
        !hasAgentExpectation &&
        !hasDiscoveredAgentRoutingExpectation
      ) {
        if (!deps.isRemotePtyId(ptyId)) {
          deps.publish({ agent: null, shellForeground: true })
        }
        return false
      }
      // Confirm before clearing: a live agent republishes identity; a genuine shell result clears it.
      scheduleRead(FOREGROUND_COMMAND_READS.settleMs, 0, 'command-finished')
      return true
    },
    onProcessExitConfirmed(process) {
      // Why: an in-flight command read owns the pane's next identity, and only a live read is ours.
      const published = deps.getPublishedEntry()
      if (
        disposed ||
        hasCommandReadInFlight() ||
        published?.agentEvidence !== 'process-read' ||
        resolveCompatibleAgentTypeForOwner(process.agent, published.agent) !== published.agent
      ) {
        return
      }
      const hadVisibleRead = hasPendingRead()
      cancelPendingRead()
      clearAgentEvidence()
      startupSampled = false
      // Without command marks, shellForeground would never lift and would block Enter from identifying the next agent.
      deps.publish({ agent: null, shellForeground: false })
      if (hadVisibleRead) {
        deps.onVisibleForegroundSettled('shell')
      }
      deps.onConfirmedShellForeground('process-exit')
    },
    dispose() {
      const hadReadAtDispose = hasPendingRead()
      disposed = true
      cancelPendingRead()
      clearAgentEvidence()
      releaseRetainedCapability(hadReadAtDispose)
    }
  }
}
