import { requiresVerifiedForegroundAgent } from '../../../../../../shared/agent-status/process/agent-process-recognition'
import { resolveDraftPasteReadyTimeoutMs } from '../../../../../../shared/agent-launch/startup/readiness/draft-paste-ready-timeout'
import { createDraftPasteReadyScanner } from '../../../../../../shared/agent-launch/startup/readiness/draft-paste-ready-scanner'
import {
  createSetupWaitGate,
  SETUP_WAIT_GATE_MAX_MS
} from '../../../../../../shared/agent-launch/startup/setup-wait-output-gate'
import { sendAgentDraftPasteContent } from '@/lib/agent-session/messaging/paste/agent-draft-paste-content'
import {
  agentHoldsPty,
  createAgentPtyOwnership,
  isOwnershipHandoffBlocked,
  type AgentPtyOwnership
} from '@/lib/agent-session/messaging/paste/agent-pty-ownership'
import {
  writeTerminalPastePtyInput,
  writeTerminalPastePtyInputBatch
} from '../../input/paste/terminal-pty-paste-writer'
import {
  createPasteReadinessTimeoutNotice,
  notifyStartupDraftPasteInterrupted
} from '@/lib/agent-session/launch/prompt/launch-agent-paste-timeout-notice'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneStartupDraft, PaneSessionBase } from '../pane-session-field-groups'

const STARTUP_DRAFT_PASTE_QUIET_MS = 1500
const STARTUP_DRAFT_OWNERSHIP_RETRY_MS = 120

export type StartupDraftPaste = {
  cleanupStartupDraftPasteTimers: () => void
  startupDraftPasteAttempted: boolean
  armStartupDraftReadinessObservation: () => void
  observeStartupDraftPasteReadiness: (data: string) => void
}

type StartupDraftPasteSession = PaneSessionBase &
  PaneStartupDraft &
  StartupDraftPaste &
  Pick<
    ConnectPanePtySession,
    | 'shouldDeliverStartupViaTerminalPaste'
    | 'startupDraftAgentConfig'
    | 'recordTerminalInputForHibernation'
    | 'unservedSshTargetId'
  >

function clearTimer(timer: ReturnType<typeof setTimeout> | null): null {
  if (timer !== null) {
    clearTimeout(timer)
  }
  return null
}

type StartupDraftWriteGate = {
  writeReady: () => boolean
  beforeFirstWrite: (() => Promise<boolean>) | undefined
  beforeEachWrite: (() => Promise<boolean>) | undefined
}

function createStartupDraftWriteGate(args: {
  ptyId: string
  ownershipAgent: NonNullable<StartupDraftPasteSession['startupDraftAgent']> | null
  ownership?: AgentPtyOwnership
  getPtyId: () => string | null
  isSettled: () => boolean
  claimPrompt: () => boolean
  settle: () => void
}): StartupDraftWriteGate {
  const { ptyId, ownershipAgent, ownership, getPtyId, isSettled, claimPrompt, settle } = args
  const writeReady = (): boolean => getPtyId() === ptyId
  const holdsOwnership = async (): Promise<boolean> => {
    if (!ownershipAgent || (ownership && isOwnershipHandoffBlocked(ptyId))) {
      return false
    }
    if (!(await agentHoldsPty(ptyId, ownershipAgent, false, ownership))) {
      return false
    }
    return !ownership || !isOwnershipHandoffBlocked(ptyId)
  }
  const beforeFirstWrite = ownershipAgent
    ? async (): Promise<boolean> => {
        if (isSettled()) {
          return false
        }
        if (!writeReady()) {
          settle()
          return false
        }
        if (!(await holdsOwnership())) {
          return false
        }
        if (isSettled() || !writeReady()) {
          return false
        }
        // Claim in the same synchronous turn as the final prompt comparison, or a typed merge could be lost.
        if (!claimPrompt()) {
          return false
        }
        settle()
        return true
      }
    : undefined
  const beforeEachWrite = ownership
    ? async (): Promise<boolean> => writeReady() && (await holdsOwnership()) && writeReady()
    : undefined
  return { writeReady, beforeFirstWrite, beforeEachWrite }
}

function createStartupDraftInputRecorder(record: () => void): (accepted: boolean) => boolean {
  let recorded = false
  return (accepted) => {
    if (accepted && !recorded) {
      // Transport paste bypasses xterm’s input signal; record it so hibernation cannot discard the composed draft.
      recorded = true
      record()
    }
    return accepted
  }
}

export function bindStartupDraftPaste(session: StartupDraftPasteSession): void {
  // Providers own startup delivery across renderer replacement; only explicit terminal paste stays renderer-owned.
  session.pendingStartupCommand = session.shouldDeliverStartupViaTerminalPaste
    ? session.paneStartup?.command
      ? { command: session.paneStartup.command, resumeSource: session.paneStartup.resumeSource }
      : null
    : null
  const startupSource = session.paneStartup?.resumeSource
  const createStartupDraftReadyScanner = (): ReturnType<typeof createDraftPasteReadyScanner> =>
    createDraftPasteReadyScanner(
      session.startupDraftAgentConfig?.draftPasteReadySignal ?? 'render-quiet-after-bracketed-paste'
    )
  let startupDraftReadyScanner = session.ownsStartupDraftPaste
    ? createStartupDraftReadyScanner()
    : null
  // A wait-for-setup pane's Setup time does not count toward the draft deadline.
  const setupWaitGate = createSetupWaitGate()
  let startupDraftReadinessArmed = false
  let startupDraftPasteSettled = !session.ownsStartupDraftPaste
  let startupDraftPasteInFlight = false
  let verifiedOwnership: AgentPtyOwnership | null = null
  let startupDraftQuietTimer: ReturnType<typeof setTimeout> | null = null
  let startupDraftHardTimer: ReturnType<typeof setTimeout> | null = null
  let startupDraftRetryTimer: ReturnType<typeof setTimeout> | null = null
  const clearStartupDraftPasteTimers = (): void => {
    startupDraftQuietTimer = clearTimer(startupDraftQuietTimer)
    startupDraftHardTimer = clearTimer(startupDraftHardTimer)
    startupDraftRetryTimer = clearTimer(startupDraftRetryTimer)
  }
  session.cleanupStartupDraftPasteTimers = (): void => {
    clearStartupDraftPasteTimers()
    startupDraftPasteSettled = true
  }
  const getStartupDraftPtyId = (): string | null => {
    const ptyId = session.transport.getPtyId()
    if (
      !ptyId ||
      startupSource?.cancelled ||
      session.disposed ||
      session.deps.paneTransportsRef.current.get(session.pane.id) !== session.transport
    ) {
      return null
    }
    return ptyId
  }
  const settleStartupDraftPaste = (): void => {
    startupDraftPasteSettled = true
    // A timed-out or started launch stays consumed across pane disposal and remount.
    session.startupDraftPasteAttempted = true
    clearStartupDraftPasteTimers()
  }
  const recordStartupDraftInput = createStartupDraftInputRecorder(() =>
    session.recordTerminalInputForHibernation()
  )
  const sendStartupDraftPaste = (ptyId: string, requireOwnership = false): void => {
    const agent = session.startupDraftAgent
    const verifiedAgent = agent && requiresVerifiedForegroundAgent(agent) ? agent : null
    const ownershipAgent = verifiedAgent ?? (requireOwnership && agent ? agent : null)
    if (requireOwnership && !ownershipAgent) {
      return
    }
    if (!ownershipAgent) {
      settleStartupDraftPaste()
    } else {
      startupDraftQuietTimer = clearTimer(startupDraftQuietTimer)
      startupDraftRetryTimer = clearTimer(startupDraftRetryTimer)
    }
    startupDraftPasteInFlight = true
    const prompt = session.startupDraftPrompt ?? ''
    let claimed = !ownershipAgent
    let promptChangedBeforeClaim = false
    const claimPrompt = (): boolean => {
      if (prompt !== (session.startupDraftPrompt ?? '')) {
        promptChangedBeforeClaim = true
        return false
      }
      claimed = true
      return true
    }
    const ownership = verifiedAgent
      ? (verifiedOwnership ??= createAgentPtyOwnership(ptyId, verifiedAgent))
      : undefined
    const { writeReady, beforeFirstWrite, beforeEachWrite } = createStartupDraftWriteGate({
      ptyId,
      ownershipAgent,
      ...(ownership ? { ownership } : {}),
      getPtyId: getStartupDraftPtyId,
      isSettled: () => startupDraftPasteSettled,
      claimPrompt,
      settle: settleStartupDraftPaste
    })
    // Share the transport queue with focus replies so ConPTY cannot race CSI I into the draft as a literal prefix.
    void sendAgentDraftPasteContent(
      ptyId,
      prompt,
      'launch',
      async (data) =>
        writeReady() &&
        recordStartupDraftInput(
          await writeTerminalPastePtyInput(session.transport, data, 'launch')
        ),
      session.transport.sendInputBatchAccepted
        ? async (chunks) =>
            writeReady() &&
            recordStartupDraftInput(
              await writeTerminalPastePtyInputBatch(session.transport, chunks, 'launch')
            )
        : undefined,
      beforeFirstWrite,
      beforeEachWrite
    )
      .catch(() => false)
      .then((pasted) => {
        startupDraftPasteInFlight = false
        if (claimed && !pasted) {
          notifyStartupDraftPasteInterrupted(prompt)
        }
        if (startupDraftPasteSettled) {
          return
        }
        if (ownershipAgent && writeReady()) {
          if (startupDraftHardTimer === null && !promptChangedBeforeClaim) {
            return
          }
          startupDraftRetryTimer = setTimeout(() => {
            startupDraftRetryTimer = null
            if (startupDraftPasteSettled) {
              return
            }
            if (writeReady()) {
              requestStartupDraftPaste(requireOwnership)
            } else {
              settleStartupDraftPaste()
            }
          }, STARTUP_DRAFT_OWNERSHIP_RETRY_MS)
          return
        }
        settleStartupDraftPaste()
      })
  }
  /** Settles without pasting and tells the user their notes weren't sent. */
  const abandonStartupDraft = (): void => {
    const agent = session.startupDraftAgent
    clearStartupDraftPasteTimers()
    if (!getStartupDraftPtyId() || !agent) {
      return
    }
    settleStartupDraftPaste()
    createPasteReadinessTimeoutNotice({
      worktreeId: session.deps.worktreeId,
      tabId: session.deps.tabId,
      agent,
      submitted: false
    }).onTimeout()
  }
  function requestStartupDraftPaste(requireOwnership = false): void {
    if (
      !session.startupDraftPrompt ||
      startupDraftPasteSettled ||
      startupDraftPasteInFlight ||
      !startupDraftReadinessArmed
    ) {
      return
    }
    const ptyId = getStartupDraftPtyId()
    if (ptyId) {
      sendStartupDraftPaste(ptyId, requireOwnership)
    }
  }
  const onStartupDraftDeadline = (): void => {
    if (session.startupDraftAgent === 'codex') {
      return abandonStartupDraft()
    }
    startupDraftHardTimer = null
    if (requiresVerifiedForegroundAgent(session.startupDraftAgent)) {
      return abandonStartupDraft()
    }
    requestStartupDraftPaste(true)
  }
  const armStartupDraftHardTimer = (
    ms = resolveDraftPasteReadyTimeoutMs(session.startupDraftAgent),
    onDeadline = onStartupDraftDeadline
  ): void => {
    if (!startupDraftReadyScanner || startupDraftPasteSettled || startupDraftHardTimer !== null) {
      return
    }
    startupDraftHardTimer = setTimeout(onDeadline, ms)
  }
  const armStartupDraftQuietTimer = (): void => {
    if (!startupDraftReadyScanner || startupDraftPasteSettled) {
      return
    }
    if (startupDraftQuietTimer !== null) {
      clearTimeout(startupDraftQuietTimer)
    }
    startupDraftQuietTimer = setTimeout(() => {
      startupDraftQuietTimer = null
      requestStartupDraftPaste()
    }, STARTUP_DRAFT_PASTE_QUIET_MS)
  }
  session.armStartupDraftReadinessObservation = (): void => {
    if (!startupDraftReadyScanner || startupDraftReadinessArmed) {
      return
    }
    startupDraftReadinessArmed = true
    armStartupDraftHardTimer()
  }
  session.observeStartupDraftPasteReadiness = (data: string): void => {
    if (!startupDraftReadyScanner || !startupDraftReadinessArmed || startupDraftPasteSettled) {
      return
    }
    const gated = setupWaitGate.observe(data)
    if (gated.phase) {
      // Output before Setup ended was the wrapper's, so the scan and timers start over.
      startupDraftReadyScanner = createStartupDraftReadyScanner()
      clearStartupDraftPasteTimers()
      if (gated.phase === 'failed') {
        // No agent will start, so later shell output must never receive the draft.
        return abandonStartupDraft()
      }
      if (gated.phase === 'waiting') {
        // Past the wrapper's own Setup limit no agent can start.
        return armStartupDraftHardTimer(SETUP_WAIT_GATE_MAX_MS, abandonStartupDraft)
      }
      armStartupDraftHardTimer()
    }
    const scanned = startupDraftReadyScanner.observe(gated.output)
    if (scanned.ready) {
      requestStartupDraftPaste()
      return
    }
    if (scanned.armQuietTimer) {
      armStartupDraftQuietTimer()
    }
  }
  if (
    session.ownsStartupDraftPaste &&
    !session.unservedSshTargetId &&
    !session.shouldDeliverStartupViaTerminalPaste
  ) {
    session.armStartupDraftReadinessObservation()
  }
}
