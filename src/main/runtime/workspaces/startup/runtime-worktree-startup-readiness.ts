import type { TerminalHoldReason } from '#shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import { assertAgentPromptRequestActive } from '../../terminal/input/agent-prompt-signals'
import type { TerminalReadinessCreation } from '../../terminal/wait/launched-agent-composer-readiness'
import {
  waitForWorktreeStartupFollowup,
  type WorktreeStartupFollowupHost
} from './worktree-startup-followup-wait'
export { waitForWorktreeStartupFollowup } from './worktree-startup-followup-wait'
import {
  createDraftPasteReadyScanner,
  resolvePasteReadySignal
} from '../../../../shared/agent-launch/startup/readiness/draft-paste-ready-scanner'
import { resolveDraftPasteReadyTimeoutMs } from '../../../../shared/agent-launch/startup/readiness/draft-paste-ready-timeout'
import {
  createSetupWaitGate,
  SETUP_WAIT_GATE_MAX_MS,
  type SetupWaitPhase
} from '../../../../shared/agent-launch/startup/setup-wait-output-gate'
import { TUI_AGENT_CONFIG } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { requiresVerifiedForegroundAgent } from '#shared/agent-status/process/agent-process-recognition'
import type { TerminalInputKind } from '../../../../shared/terminal/input/terminal-input-kind'
import type { WorktreeStartupFollowup } from './runtime-worktree-agent-startup'
import { AGENT_READY_TIMEOUT_MS } from '../../rpc/methods/agent-launch/agent-launch-readiness-budget'
import {
  deliverTerminalAgentLaunchPrompt,
  writePrePastePrefix,
  type TerminalPromptRuntime
} from '../../rpc/methods/agent-launch/agent-launch-terminal-prompt'
import {
  launchedAgentTerminalBinding,
  pinLaunchedAgentWriteOwnership
} from '../../terminal/wait/launched-agent-write-guard'

const BRACKETED_PASTE_QUIET_MS = 1500
// Shells enable bracketed paste at their prompt; only markers after the last command handoff (?2004l) belong to the agent.
const DECRST_BRACKETED_PASTE = '\x1b[?2004l'
// Bound the final foreground read so a past-due wait cannot hang on SSH's 30s channel timeout.
const DEADLINE_SETTLE_CHECK_MS = 2_000

export type WorktreeStartupReadinessHost = WorktreeStartupFollowupHost & {
  subscribeToData: (ptyId: string, listener: (data: string) => void) => () => void
  readRecentOutput: (ptyId: string) => string | undefined
  write: (ptyId: string, data: string, inputKind: TerminalInputKind) => void
}

export type StartupFollowupPromptOptions = {
  onHold?: (reason: TerminalHoldReason) => void
  signal?: AbortSignal
  assertContinuation?: () => void
  manualContinuation?: { unconfirmed: () => void }
  agentLaunch?: boolean
  terminalCreation?: TerminalReadinessCreation
  assertBeforePromptWrite?: () => void
}

/** A post-start agent's first prompt: its process in front can still drop typed text (#10336). */
export async function deliverStartupFollowupPrompt(
  runtime: TerminalPromptRuntime,
  host: WorktreeStartupReadinessHost,
  handle: string,
  { agent, prompt, beforePaste }: WorktreeStartupFollowup,
  options: StartupFollowupPromptOptions = {}
): Promise<boolean> {
  const { signal, assertContinuation, manualContinuation } = options
  const verifiedOnly = requiresVerifiedForegroundAgent(agent)
  try {
    assertAgentPromptRequestActive(signal)
    const write = (id: string, data: string) => {
      assertContinuation?.()
      host.write(id, data, 'launch')
    }
    const ptyId = host.getPtyId(handle)
    // Verified-only agents pin the first verified process at readiness so a replacement during the wait cannot take the prompt.
    if (verifiedOnly) {
      // Verified-only foreground acquisition shares the normal composer budget; it must not add a
      // second 60s wait after this one.
      const readinessDeadline = Date.now() + AGENT_READY_TIMEOUT_MS
      const binding = ptyId ? launchedAgentTerminalBinding(runtime, ptyId) : null
      if (
        !ptyId ||
        !binding ||
        binding.identity === undefined ||
        binding.incarnation === undefined
      ) {
        console.warn(
          '[agent-startup] agent foreground process proof was missing; its prompt was not delivered'
        )
        return false
      }
      const proof: { verifiedProcessKey?: string } = {}
      const returnedPtyId = await waitForWorktreeStartupFollowup(
        host,
        handle,
        agent,
        signal,
        proof,
        { deadline: readinessDeadline, onHold: options.onHold }
      )
      if (!returnedPtyId || Date.now() >= readinessDeadline) {
        console.warn(
          '[agent-startup] agent did not come to the front in time; its prompt was not delivered'
        )
        return false
      }
      const afterBinding = launchedAgentTerminalBinding(runtime, ptyId)
      if (
        returnedPtyId !== ptyId ||
        host.getPtyId(handle) !== ptyId ||
        afterBinding.identity !== binding.identity ||
        afterBinding.incarnation !== binding.incarnation
      ) {
        console.warn(
          '[agent-startup] agent foreground process proof changed; its prompt was not delivered'
        )
        return false
      }
      const initialOwnership = pinLaunchedAgentWriteOwnership(
        runtime,
        ptyId,
        proof.verifiedProcessKey
      )
      if (!initialOwnership) {
        console.warn(
          '[agent-startup] agent foreground process proof was missing; its prompt was not delivered'
        )
        return false
      }
      return await deliverTerminalAgentLaunchPrompt({
        ...options,
        runtime,
        handle,
        agent,
        freshLaunch: true,
        text: prompt,
        unprovableHost: 'write-if-shell-provable',
        beforePaste,
        writeBeforePaste: write,
        initialOwnership,
        readinessDeadline
      })
    }
    // Where no read proves the agent in front (Windows), its process must be seen first: a lone shell's prompt also reads as ready.
    if (ptyId && runtime.parts.agents.launchedAgentHostProvesAgent(ptyId) === false) {
      const proof: { verifiedProcessKey?: string } = {}
      if (
        !(await waitForWorktreeStartupFollowup(host, handle, agent, signal, proof, {
          onHold: options.onHold
        }))
      ) {
        console.warn(
          '[agent-startup] agent did not come to the front; its prompt was not delivered'
        )
        return false
      }
      // WSL and SSH-to-Windows cannot prove a lone shell either: keep their typed follow-up; agent.launch refused there.
      const typed = !options.agentLaunch && !manualContinuation
      if (typed && runtime.parts.agents.launchedAgentHostProvesShellAlone(ptyId) !== true) {
        await writePrePastePrefix({
          beforePaste,
          ptyId,
          write,
          beforeWrite: () => options.assertBeforePromptWrite?.(),
          signal
        })
        assertAgentPromptRequestActive(signal)
        options.assertBeforePromptWrite?.()
        write(ptyId, `${prompt}\r`)
        return true
      }
    }
    return await deliverTerminalAgentLaunchPrompt({
      ...options,
      runtime,
      handle,
      agent,
      freshLaunch: true,
      text: prompt,
      unprovableHost: 'write-if-shell-provable',
      beforePaste,
      writeBeforePaste: write
    })
  } catch {
    console.warn('[agent-startup] failed to deliver the startup prompt')
    return false
  }
}

export type StartupDraftReadinessOptions = {
  timeoutMs?: number
  requireComposerMarker?: boolean
  signal?: AbortSignal
  /** Veto unsafe screen input while continuing to scan for the next marker or quiet window. */
  accept?: (ptyId: string) => boolean | Promise<boolean>
  /** Ignore shell-owned bracketed paste before the last ?2004l and reject signals while a shell is proven in front. */
  isShellInFront?: (ptyId: string) => Promise<boolean>
  /** Enter follows the paste, so the agent's submit signal is waited for instead of its draft one. */
  submit?: boolean
  /** A wait-for-setup pane's Setup time does not count: the deadline restarts when Setup ends. */
  afterSetup?: boolean
}

export function waitForWorktreeStartupDraft(
  host: WorktreeStartupReadinessHost,
  handle: string,
  agent: TuiAgent,
  options: StartupDraftReadinessOptions = {}
): Promise<string | null> {
  const ptyId = host.getPtyId(handle)
  if (!ptyId || options.signal?.aborted) {
    return Promise.resolve(null)
  }
  const signal = resolvePasteReadySignal(TUI_AGENT_CONFIG[agent], options.submit === true)
  const isShellInFront = options.isShellInFront
  return new Promise((resolve) => {
    let settled = false
    let scanner = createDraftPasteReadyScanner(signal)
    let quietTimer: NodeJS.Timeout | null = null
    // After submit grace expires, each subsequent matching read is a signal and must pass settle checks.
    let graceTimer: NodeJS.Timeout | null = null
    let graceElapsed = false
    let hardTimer: NodeJS.Timeout | null = null
    let deadlineCheckTimer: NodeJS.Timeout | null = null
    let unsubscribe: (() => void) | null = null
    const setupGate = options.afterSetup ? createSetupWaitGate() : null
    // A check begun before a shell handoff cannot settle after it.
    let handoffs = 0
    let handoffCarry = ''
    let checking = false
    /** The hand-off count at a signal that fired while a check ran. */
    let recheckAt: number | null = null
    const onAbort = (): void => finish(null)
    const clear = (t: NodeJS.Timeout | null): null => {
      if (t) {
        clearTimeout(t)
      }
      return null
    }
    const clearGrace = (): void => {
      graceTimer = clear(graceTimer)
      graceElapsed = false
    }
    const finish = (value: string | null): void => {
      if (settled) {
        return
      }
      settled = true
      quietTimer = clear(quietTimer)
      hardTimer = clear(hardTimer)
      deadlineCheckTimer = clear(deadlineCheckTimer)
      clearGrace()
      unsubscribe?.()
      options.signal?.removeEventListener('abort', onAbort)
      resolve(value)
    }
    /** The screen holds nothing the input must not answer and no shell is proven in front. */
    const passesSettleChecks = async (): Promise<boolean> =>
      (!options.accept || (await options.accept(ptyId))) &&
      !(isShellInFront && (await isShellInFront(ptyId)))
    /** Settles a fired signal once its screen is clear and no shell is proven in front. */
    const settleSignal = async (signalHandoffs: number): Promise<void> => {
      checking = true
      try {
        if (!(await passesSettleChecks())) {
          return
        }
        if (signalHandoffs === handoffs) {
          finish(ptyId)
        }
      } catch {
        // Failed settle checks wait for the next agent signal.
      } finally {
        checking = false
        const next = recheckAt
        recheckAt = null
        if (next === handoffs && !settled) {
          void settleSignal(next)
        }
      }
    }
    const onSignal = (): void => {
      if (checking) {
        recheckAt = handoffs
        return
      }
      void settleSignal(handoffs)
    }
    /** The part of a chunk after the shell's last hand-off in it, resetting the scan at one. */
    const sinceShellHandoff = (chunk: string): string => {
      const window = handoffCarry + chunk
      // Retain one byte less than the sequence to rejoin split handoffs without double counting.
      handoffCarry = window.slice(-(DECRST_BRACKETED_PASTE.length - 1))
      const handoff = window.lastIndexOf(DECRST_BRACKETED_PASTE)
      if (handoff === -1) {
        return chunk
      }
      handoffs += 1
      scanner = createDraftPasteReadyScanner(signal)
      quietTimer = clear(quietTimer)
      clearGrace()
      return window.slice(handoff + DECRST_BRACKETED_PASTE.length)
    }
    const observe = (chunk: string): void => {
      if (settled) {
        return
      }
      const gated = setupGate?.observe(chunk)
      if (gated?.phase) {
        restartForSetupPhase(gated.phase)
        if (settled) {
          return
        }
      }
      const output = gated ? gated.output : chunk
      const data = isShellInFront ? sinceShellHandoff(output) : output
      const result = scanner.observe(data)
      if (result.ready) {
        return onSignal()
      }
      if (result.readyAfterMs === null) {
        clearGrace()
      } else if (typeof result.readyAfterMs === 'number') {
        if (graceElapsed) {
          onSignal()
        } else if (!graceTimer) {
          graceTimer = setTimeout(() => {
            graceTimer = null
            graceElapsed = true
            onSignal()
          }, result.readyAfterMs)
        }
      }
      if (result.armQuietTimer && !options.requireComposerMarker) {
        quietTimer = clear(quietTimer)
        quietTimer = setTimeout(onSignal, BRACKETED_PASTE_QUIET_MS)
      }
    }
    options.signal?.addEventListener('abort', onAbort)
    unsubscribe = host.subscribeToData(ptyId, observe)
    // A deadline during submit grace gets one final settle check.
    const onDeadline = (): void => {
      if (!graceTimer && !graceElapsed) {
        return finish(null)
      }
      const deadlineHandoffs = handoffs
      deadlineCheckTimer = setTimeout(() => finish(null), DEADLINE_SETTLE_CHECK_MS)
      void passesSettleChecks().then(
        (passes) => finish(passes && deadlineHandoffs === handoffs ? ptyId : null),
        () => finish(null)
      )
    }
    const armDeadline = (
      ms = options.timeoutMs ?? resolveDraftPasteReadyTimeoutMs(agent)
    ): void => {
      hardTimer = setTimeout(onDeadline, ms)
    }
    /** Output before Setup ended was the wrapper's, so its scan and timers start over. */
    function restartForSetupPhase(phase: SetupWaitPhase): void {
      if (phase === 'failed') {
        return finish(null)
      }
      // A check begun on the wrapper's output cannot settle.
      handoffs += 1
      scanner = createDraftPasteReadyScanner(signal)
      quietTimer = clear(quietTimer)
      clearGrace()
      hardTimer = clear(hardTimer)
      armDeadline(phase === 'waiting' ? SETUP_WAIT_GATE_MAX_MS : undefined)
    }
    armDeadline()
    const replay = host.readRecentOutput(ptyId)
    if (replay) {
      observe(replay)
    }
  })
}
