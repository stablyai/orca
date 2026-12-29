import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import {
  classifyTerminalCreationFailure,
  readTerminalStartFailure,
  terminalExitError
} from '../../../../shared/terminal/pty/lifecycle/terminal-start-failure'
/** Fresh-launch signals require shell handoff plus dialog/provisional-header vetoes; shells also enable bracketed paste.
 * Captured-marker agents wait for their marker; others may fall back to tui-idle within the remaining budget.
 * Readiness alone never authorizes writing: the foreground guard must still admit the agent. */

import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { RuntimeTerminalWait } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { resolveDraftPasteReadyTimeoutMs } from '../../../../shared/agent-launch/startup/readiness/draft-paste-ready-timeout'
import { TUI_AGENT_CONFIG } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { draftPasteReadySignalHasMarker } from '../../../../shared/agent-launch/startup/readiness/draft-paste-ready-scanner'
import { nameOnlyIdleNeedsCorroboration } from './tui-idle-evidence'
import type { AgentResumePart } from '../../agent-session/lifecycle/agent-resume-part'
import type { PtyHostPart } from '../lifecycle/pty-host-part'
import type { TerminalOutputPart } from '../output/terminal-output-part'
import type { StartupPromptsPart } from '../../workspaces/startup/startup-prompts-part'
import { failOnLaunchedAgentExit, launchedAgentExitMessage } from './launched-agent-exit-watch'
import { showsHoldAnchor } from '../../agent-state-rules/agent-state-text-anchors'
import { detectTerminalWaitBlockedReason } from './terminal-wait-detection'
import { detectAntigravityAnnouncementBlockedReason } from './antigravity-readiness-screen'
import { waitForLaunchTuiIdle, type LaunchTuiIdleRuntime } from './antigravity-announcement-dismiss'
import { waitForCarriedWorkerReady } from './carried-worker-prompt-readiness'

export type LaunchedAgentReadinessLane = 'composer-marker' | 'tui-idle'

export function getLaunchedAgentReadinessLane(agent: TuiAgent): LaunchedAgentReadinessLane {
  return TUI_AGENT_CONFIG[agent].composerReadyCaptures?.length ? 'composer-marker' : 'tui-idle'
}

export type LaunchedAgentReadinessRuntime = LaunchTuiIdleRuntime & {
  parts: {
    output: Pick<TerminalOutputPart, 'readExitedLaunchOutput' | 'readRecentTerminalOutput'>
    ptyHost: Pick<PtyHostPart, 'getPtyLivenessVerdict'>
    startupPrompts: Pick<StartupPromptsPart, 'waitForFreshWorkerComposer'>
    resume: Pick<AgentResumePart, 'wakeSleptAgentHandle'>
  }
}

export type TerminalReadinessCreation = Pick<
  RuntimeTerminalCreate,
  'handle' | 'ptyId' | 'incarnationId' | 'isReattach' | 'agentSessionDisposition'
>

/** The PTY this creation spawned for `handle`; a reattached or adopted pane launched nothing new. */
export function freshLaunchPtyId(
  handle: string,
  creation: TerminalReadinessCreation | undefined
): string | null {
  return creation &&
    creation.handle === handle &&
    !creation.isReattach &&
    creation.agentSessionDisposition !== 'adopted' &&
    creation.ptyId
    ? creation.ptyId
    : null
}

function readinessFailure(
  runtime: LaunchedAgentReadinessRuntime,
  handle: string,
  creation: TerminalReadinessCreation | undefined,
  error: unknown
): unknown {
  if (readTerminalStartFailure(error)) {
    return error
  }
  const ptyId = freshLaunchPtyId(handle, creation)
  const verdict = ptyId ? runtime.parts.ptyHost.getPtyLivenessVerdict(ptyId) : null
  if (
    !ptyId ||
    !creation?.incarnationId ||
    verdict?.status !== 'exited' ||
    verdict.incarnationId !== creation.incarnationId
  ) {
    return error
  }
  const failure = classifyTerminalCreationFailure(error, {
    id: ptyId,
    incarnationId: creation.incarnationId
  })
  const output = runtime.parts.output.readExitedLaunchOutput(ptyId, creation.incarnationId)
  if (!output || !(failure instanceof Error)) {
    return failure
  }
  // The PTY's death is the real reason, whichever wait noticed it.
  const message = launchedAgentExitMessage(output)
  return Object.defineProperties(new Error(message), {
    ...Object.getOwnPropertyDescriptors(failure),
    message: { value: message, configurable: true, writable: true }
  })
}

export function waitWatchingForAgentExit<T>(
  runtime: LaunchedAgentReadinessRuntime,
  handle: string,
  agent: TuiAgent,
  creation: TerminalReadinessCreation | undefined,
  signal: AbortSignal | undefined,
  wait: (signal?: AbortSignal) => Promise<T>
): Promise<T> {
  const ptyId = freshLaunchPtyId(handle, creation)
  return ptyId ? failOnLaunchedAgentExit(runtime, ptyId, agent, signal, wait) : wait(signal)
}

/** Startup dialogs and hold anchors veto signals; Codex's provisional loading header discards input. */
export function readFreshComposerHold(
  waitText: string,
  screenLines: readonly string[] | null
): 'dialog' | 'starting' | null {
  if (
    detectTerminalWaitBlockedReason(waitText) !== null ||
    (screenLines !== null && detectTerminalWaitBlockedReason(screenLines.join('\n')) !== null) ||
    detectAntigravityAnnouncementBlockedReason(screenLines, waitText) !== null
  ) {
    return 'dialog'
  }
  return showsHoldAnchor(waitText.toLowerCase()) ? 'starting' : null
}

/** Workers wait for proven markers or tui-idle; their pre-Enter render wait avoids the desktop paste's later cue. */
export async function waitForWorkerStartComposer(
  runtime: LaunchedAgentReadinessRuntime,
  handle: string,
  agent: TuiAgent,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<RuntimeTerminalWait> {
  if (getLaunchedAgentReadinessLane(agent) === 'composer-marker') {
    return runtime.parts.startupPrompts.waitForFreshWorkerComposer(
      handle,
      agent,
      timeoutMs,
      signal && { signal }
    )
  }
  if (!workerStartReadsComposerMarker(agent)) {
    return waitForLaunchTuiIdle(runtime, handle, agent, timeoutMs, signal)
  }
  const stop = new AbortController()
  const lanes = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal
  try {
    return await firstAnswer(
      runtime.parts.input.waitForTerminal(handle, {
        condition: 'tui-idle',
        timeoutMs,
        launchReadiness: true,
        signal: lanes
      }),
      runtime.parts.startupPrompts.waitForFreshWorkerComposer(handle, agent, timeoutMs, {
        requireComposerMarker: true,
        signal: lanes
      })
    )
  } finally {
    stop.abort()
  }
}

/**
 * An agent whose composer draws a marker, and whose only rest signal is its bare name (which a
 * launch holds to quiet output) or a title the user can turn off: that marker answers first. Grok
 * draws its glyph at 0.6 s, then animates its logo for ten; Claude without its title never settles.
 */
export function workerStartReadsComposerMarker(agent: TuiAgent): boolean {
  const config = TUI_AGENT_CONFIG[agent]
  const signal = config.draftPasteReadySignal
  return (
    signal !== undefined &&
    draftPasteReadySignalHasMarker(signal) &&
    (config.workerStartReadsComposerMarker === true || !nameOnlyIdleNeedsCorroboration(agent))
  )
}

/** First answer wins; reject only after both fail, preferring the idle error. */
function firstAnswer(
  idle: Promise<RuntimeTerminalWait>,
  marker: Promise<RuntimeTerminalWait>
): Promise<RuntimeTerminalWait> {
  return new Promise((resolve, reject) => {
    let failures = 0
    let idleError: unknown
    const fail = (error: unknown, fromIdle: boolean): void => {
      if (fromIdle) {
        idleError = error
      }
      failures += 1
      if (failures === 2) {
        reject(idleError ?? error)
      }
    }
    idle.then(resolve, (error: unknown) => fail(error, true))
    marker.then(resolve, (error: unknown) => fail(error, false))
  })
}

export async function waitForWorkerAgentReady(
  runtime: LaunchedAgentReadinessRuntime,
  handle: string,
  args: {
    agent: TuiAgent | undefined
    reusesTerminal: boolean
    timeoutMs: number
    creation?: TerminalReadinessCreation
    carriedPrompt?: Parameters<typeof waitForCarriedWorkerReady>[2]
    signal?: AbortSignal
    /** Runs once the fresh or woken agent is ready, before the caller hands anything over. */
    onStartedAgentReady?: (scope: { deadline: number; signal: AbortSignal }) => void | Promise<void>
  }
): Promise<RuntimeTerminalWait> {
  const { agent, carriedPrompt } = args
  const deadline = Date.now() + args.timeoutMs
  try {
    if (args.reusesTerminal) {
      // A reused slept agent resumes in place first, so its authority is read from the woken process.
      await runtime.parts.resume.wakeSleptAgentHandle(handle, {
        timeoutMs: args.timeoutMs,
        ...(args.signal ? { signal: args.signal } : {})
      })
    }
    const timeoutMs = args.onStartedAgentReady ? deadline - Date.now() : args.timeoutMs
    if (args.onStartedAgentReady && timeoutMs <= 0) {
      throw new Error('timeout')
    }
    const result = await (agent && !args.reusesTerminal
      ? waitWatchingForAgentExit(runtime, handle, agent, args.creation, args.signal, (signal) =>
          carriedPrompt
            ? waitForCarriedWorkerReady(runtime, handle, carriedPrompt, timeoutMs, signal)
            : waitForWorkerStartComposer(runtime, handle, agent, timeoutMs, signal)
        )
      : // A reused pane's agent queues or steers a task sent mid-turn, as it does mail.
        runtime.parts.input.waitForTerminal(handle, {
          condition: 'tui-idle',
          timeoutMs,
          acceptsMidTurnInput: true,
          ...(args.signal ? { signal: args.signal } : {})
        }))
    const ready = args.reusesTerminal
      ? result
      : requireFreshReadiness(runtime, handle, args.creation, result)
    if (ready.satisfied && args.onStartedAgentReady) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        throw new Error('timeout')
      }
      const budget = new AbortController()
      const signal = args.signal ? AbortSignal.any([args.signal, budget.signal]) : budget.signal
      signal.throwIfAborted()
      const timer = setTimeout(() => budget.abort(new Error('timeout')), remaining)
      try {
        await waitForPromiseWithSignal(
          Promise.resolve(args.onStartedAgentReady({ deadline, signal })),
          signal
        )
        signal.throwIfAborted()
        if (Date.now() >= deadline) {
          throw new Error('timeout')
        }
      } finally {
        clearTimeout(timer)
      }
    }
    return ready
  } catch (error) {
    throw args.reusesTerminal ? error : readinessFailure(runtime, handle, args.creation, error)
  }
}

function requireFreshReadiness(
  runtime: LaunchedAgentReadinessRuntime,
  handle: string,
  creation: TerminalReadinessCreation | undefined,
  result: RuntimeTerminalWait
): RuntimeTerminalWait {
  if (result.status === 'exited') {
    const error = readinessFailure(
      runtime,
      handle,
      creation,
      terminalExitError('terminal_exited', result.exitCause)
    )
    if (readTerminalStartFailure(error)) {
      throw error
    }
  }
  return result
}

/** Fall back from composer detection to tui-idle using only the remaining launch budget. */
async function waitForLaunchedAgentComposerImpl(
  runtime: LaunchedAgentReadinessRuntime,
  handle: string,
  agent: TuiAgent,
  timeoutMs: number,
  signal?: AbortSignal,
  creation?: TerminalReadinessCreation
): Promise<RuntimeTerminalWait> {
  const abort = signal ? { signal } : {}
  if (getLaunchedAgentReadinessLane(agent) === 'composer-marker') {
    return runtime.parts.startupPrompts.waitForFreshWorkerComposer(
      handle,
      agent,
      timeoutMs,
      signal ? abort : undefined
    )
  }
  const startedAt = Date.now()
  try {
    return await runtime.parts.startupPrompts.waitForFreshWorkerComposer(
      handle,
      agent,
      Math.min(timeoutMs, resolveDraftPasteReadyTimeoutMs(agent)),
      { requireComposerMarker: false, stopOnDialog: true, ...abort }
    )
  } catch (error) {
    const failure = readinessFailure(runtime, handle, creation, error)
    if (readTerminalStartFailure(failure)) {
      throw failure
    }
    // tui-idle classifies timeout/dialog/unreadable panes and rejects lost handles.
  }
  return runtime.parts.input.waitForTerminal(handle, {
    condition: 'tui-idle',
    timeoutMs: Math.max(1, timeoutMs - (Date.now() - startedAt)),
    launchReadiness: true,
    ...abort
  })
}

export async function waitForLaunchedAgentComposer(
  ...args: Parameters<typeof waitForLaunchedAgentComposerImpl>
): Promise<RuntimeTerminalWait> {
  const [runtime, handle, agent, timeoutMs, signal, creation] = args
  try {
    return requireFreshReadiness(
      runtime,
      handle,
      creation,
      await waitWatchingForAgentExit(runtime, handle, agent, creation, signal, (watchSignal) =>
        waitForLaunchedAgentComposerImpl(runtime, handle, agent, timeoutMs, watchSignal, creation)
      )
    )
  } catch (error) {
    throw readinessFailure(runtime, handle, creation, error)
  }
}
