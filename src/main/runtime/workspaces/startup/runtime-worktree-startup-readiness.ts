import type { TerminalHoldReason } from '#shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import { assertAgentPromptRequestActive } from '../../terminal/input/agent-prompt-signals'
import type { TerminalReadinessCreation } from '../../terminal/wait/launched-agent-composer-readiness'
import { isShellProcess } from '#shared/agent-status/process/shell-process-detection'
import { isAgentForegroundProcess } from '#shared/agent-status/process/agent-process-recognition'
import {
  createDraftPasteReadyScanner,
  resolvePasteReadySignal
} from '#shared/agent-launch/startup/readiness/draft-paste-ready-scanner'
import { resolveDraftPasteReadyTimeoutMs } from '#shared/agent-launch/startup/readiness/draft-paste-ready-timeout'
import {
  createSetupWaitGate,
  SETUP_WAIT_GATE_MAX_MS,
  type SetupWaitPhase
} from '#shared/agent-launch/startup/setup-wait-output-gate'
import { TUI_AGENT_CONFIG } from '#shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { TerminalInputKind } from '#shared/terminal/input/terminal-input-kind'
import type { WorktreeStartupFollowup } from './runtime-worktree-agent-startup'
import {
  deliverTerminalAgentLaunchPrompt,
  waitThroughBlockingPrompts,
  writePrePastePrefix,
  type TerminalPromptRuntime
} from '../../rpc/methods/agent-launch/agent-launch-terminal-prompt'

const BRACKETED_PASTE_QUIET_MS = 1500
// Shells enable bracketed paste at their prompt; only markers after the last command handoff (?2004l) belong to the agent.
const DECRST_BRACKETED_PASTE = '\x1b[?2004l'
// Bound the final foreground read so a past-due wait cannot hang on SSH's 30s channel timeout.
const DEADLINE_SETTLE_CHECK_MS = 2_000

export type WorktreeStartupReadinessHost = {
  getPtyId: (handle: string) => string | null
  getForegroundProcess: (ptyId: string) => Promise<string | null>
  hasChildProcesses?: (ptyId: string) => Promise<boolean>
  subscribeToData: (ptyId: string, listener: (data: string) => void) => () => void
  readRecentOutput: (ptyId: string) => string | undefined
  write: (ptyId: string, data: string, inputKind: TerminalInputKind) => boolean | void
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
  try {
    assertAgentPromptRequestActive(signal)
    const write = (id: string, data: string) => {
      assertContinuation?.()
      host.write(id, data, 'launch')
    }
    const ptyId = host.getPtyId(handle)
    // Where no read proves the agent in front (Windows), its process must be seen first: a lone shell's prompt also reads as ready.
    if (ptyId && runtime.parts.agents.launchedAgentHostProvesAgent(ptyId) === false) {
      if (!(await waitForWorktreeStartupFollowup(host, handle, agent, signal, options.onHold))) {
        console.warn(
          '[agent-startup] agent did not come to the front; its prompt was not delivered'
        )
        return false
      }
      // WSL and SSH-to-Windows cannot prove a lone shell either: keep their typed follow-up; agent.launch refused there.
      const typed = !options.agentLaunch && !manualContinuation
      if (typed && runtime.parts.agents.launchedAgentHostProvesShellAlone(ptyId) !== true) {
        if (TUI_AGENT_CONFIG[agent].workerStartReadsComposerMarker) {
          const wait = await waitThroughBlockingPrompts(
            runtime,
            handle,
            agent,
            true,
            undefined,
            signal,
            options.terminalCreation
          ).catch(() => null)
          if (!wait?.satisfied) {
            options.onHold?.(wait?.blockedReason ? 'launch_dialog' : 'launch_unready')
            return false
          }
        }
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
  } catch (error) {
    console.warn('[agent-startup] failed to deliver the startup prompt:', error)
    return false
  }
}

export async function waitForWorktreeStartupFollowup(
  host: WorktreeStartupReadinessHost,
  handle: string,
  agent: TuiAgent,
  signal?: AbortSignal,
  onHold?: StartupFollowupPromptOptions['onHold']
): Promise<string | null> {
  const fail = (shell = false) => {
    onHold?.(shell ? 'launch_foreground_shell' : 'launch_foreground_unknown')
    return null
  }
  const ptyId = host.getPtyId(handle)
  if (!ptyId) {
    return fail()
  }
  let lastForeground: string | null = null
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
    if (signal?.aborted) {
      return fail()
    }
    lastForeground = null
    try {
      const foregroundProcess = await host.getForegroundProcess(ptyId)
      lastForeground = foregroundProcess
      if (
        isAgentForegroundProcess(foregroundProcess, agent) ||
        (attempt >= 4 &&
          foregroundProcess?.trim() &&
          !isShellProcess(foregroundProcess) &&
          ((await host.hasChildProcesses?.(ptyId).catch(() => false)) ?? false))
      ) {
        return ptyId
      }
    } catch {
      // Ignore transient PTY inspection failures and keep polling.
    }
  }
  return fail(!!lastForeground?.trim() && isShellProcess(lastForeground))
}

type StartupDraftReadinessOptions = {
  timeoutMs?: number
  requireComposerMarker?: boolean
  signal?: AbortSignal
  /** Veto unsafe screen input while continuing to scan for the next marker or quiet window. */
  accept?: (ptyId: string) => boolean | Promise<boolean>
  /** Require extra evidence (e.g. Claude's own rest title) before silence can count as ready. */
  acceptQuiet?: (ptyId: string) => boolean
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
  agent: TuiAgent | null,
  options: StartupDraftReadinessOptions = {}
): Promise<string | null> {
  const ptyId = host.getPtyId(handle)
  if (!ptyId || options.signal?.aborted) {
    return Promise.resolve(null)
  }
  const signal = resolvePasteReadySignal(
    agent ? TUI_AGENT_CONFIG[agent] : null,
    options.submit === true
  )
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
        quietTimer = setTimeout(() => {
          if (!options.acceptQuiet || options.acceptQuiet(ptyId)) {
            onSignal()
          }
        }, BRACKETED_PASTE_QUIET_MS)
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
      ms = options.timeoutMs ?? resolveDraftPasteReadyTimeoutMs(agent ?? undefined)
    ): void => {
      if (ms > 0) {
        hardTimer = setTimeout(onDeadline, ms)
      }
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
