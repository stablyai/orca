import type {
  RuntimeTerminalWait as RuntimeTerminalWaitResult,
  RuntimeTerminalWaitCondition
} from '#shared/terminal/runtime/runtime-terminal-contracts'
import {
  buildPtyTerminalWaitBlockedResult,
  buildPtyTerminalWaitExitError,
  buildPtyTerminalWaitResult,
  getPtyTerminalState
} from './terminal-wait-results'
import { readsTrustedScreen } from '../../agent-state-rules/agent-state-rules-engine'
import { showsScreenProbeBanner } from '../../agent-state-rules/agent-state-text-anchors'
import { readTerminalWaitText } from './terminal-wait-tail-state'
import { evaluateTuiIdle, type TuiIdleVerdict } from './tui-idle-evidence'
import { settlesForMidTurnInput } from './terminal-delivery-refusal'
import {
  outputClockOf,
  ptyTuiIdleEvidence,
  type TuiIdleEvidenceSource
} from './tui-idle-evidence-source'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { GjcLaunchReadiness, TerminalWaiter } from './terminal-waiter'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { RuntimeTerminalIdlePolls } from './terminal-idle-polls'
import { TUI_IDLE_DEFAULT_TIMEOUT_MS } from './terminal-idle-policy'
import type { RuntimeTerminalWaiterRegistry } from './terminal-waiter-registry'

/** Probe unseen/provider-only panes and clockless screen-ruled agents with untrusted restored models; clocked panes settle through quiet polling. profile.screenProbeBanner also opts in. */
function shouldProbeVisibleScreen(
  paneAgent: TuiAgent | null,
  record: Pick<RuntimePtyWorktreeRecord, 'lastAgentStatus'>,
  outputClockAt: number | null,
  waitText: string
): boolean {
  return (
    (record.lastAgentStatus === null && waitText.length === 0) ||
    showsScreenProbeBanner(waitText) ||
    (readsTrustedScreen(paneAgent) && outputClockAt === null)
  )
}

type RuntimeTerminalWaitDependencies = TuiIdleEvidenceSource & {
  /** The terminal a handle names for this wait; throws `terminal_handle_stale` when it names none. */
  getTerminalPty(
    handle: string,
    condition: RuntimeTerminalWaitCondition
  ): { pty: RuntimePtyWorktreeRecord }
  /** A disconnected terminal that may still run, so an exit wait keeps waiting for its end. */
  exitUnsettled(pty: RuntimePtyWorktreeRecord): boolean
  startVisibleReadProbe(
    waiter: TerminalWaiter,
    waiterTimeoutMs: number,
    agent: TuiAgent | null
  ): void
}

function remainingGjcLaunchWait(
  launch: GjcLaunchReadiness,
  pty: RuntimePtyWorktreeRecord,
  signal: AbortSignal | undefined
): number {
  if (signal?.aborted) {
    throw new Error('request_aborted')
  }
  if (launch.ptyId !== pty.ptyId || launch.incarnationId !== pty.incarnationId) {
    throw new Error('terminal_handle_stale')
  }
  // The fallback may reach registration after lazy imports have spent its budget.
  const remaining = launch.deadlineAt - Date.now()
  if (remaining <= 0) {
    throw new Error('timeout')
  }
  return remaining
}

export class RuntimeTerminalWait {
  constructor(
    private readonly deps: RuntimeTerminalWaitDependencies,
    private readonly waiters: RuntimeTerminalWaiterRegistry,
    private readonly polls: RuntimeTerminalIdlePolls
  ) {}

  /** Why one helper: the immediate check and the poll must rank the same terminal the same way. */
  private evaluate(
    pty: RuntimePtyWorktreeRecord,
    waitText: string,
    acceptsMidTurnInput: boolean | undefined,
    launchReadiness: boolean | undefined
  ): { verdict: TuiIdleVerdict; ready: boolean } {
    const evidence = ptyTuiIdleEvidence(this.deps, pty, () => waitText, acceptsMidTurnInput)
    const verdict = evaluateTuiIdle({ ...evidence, launchReadiness })
    return {
      verdict,
      ready:
        verdict.kind === 'ready-strong' ||
        (!!acceptsMidTurnInput && settlesForMidTurnInput(verdict, pty.ptyId, this.deps))
    }
  }

  async wait(
    handle: string,
    options?: {
      condition?: RuntimeTerminalWaitCondition
      timeoutMs?: number
      signal?: AbortSignal
      /** Main-internal, never on the wire: see `TerminalWaiter.launchReadiness`. */
      launchReadiness?: boolean
      gjcLaunch?: GjcLaunchReadiness
      /** Main-internal, never on the wire: see `TerminalWaiter.acceptsMidTurnInput`. */
      acceptsMidTurnInput?: boolean
      /** Main-internal, never on the wire: see `TerminalWaiter.outlivesRenderer`. */
      outlivesRenderer?: true
    }
  ): Promise<RuntimeTerminalWaitResult> {
    const condition = options?.condition ?? 'exit'
    const { pty } = this.deps.getTerminalPty(handle, condition)
    if (condition === 'exit' && !pty.connected && !this.deps.exitUnsettled(pty)) {
      return buildPtyTerminalWaitResult(handle, condition, pty)
    }
    if (condition !== 'exit' && getPtyTerminalState(pty) === 'exited') {
      throw buildPtyTerminalWaitExitError(pty)
    }
    const gjcLaunch = options?.gjcLaunch
    const remaining = gjcLaunch ? remainingGjcLaunchWait(gjcLaunch, pty, options?.signal) : null
    const waitText = gjcLaunch ? '' : readTerminalWaitText(pty)
    // Only strong verdicts settle synchronously; weak evidence needs the poll's rendered-screen check.
    const ranked =
      condition === 'tui-idle' && !gjcLaunch
        ? this.evaluate(pty, waitText, options?.acceptsMidTurnInput, options?.launchReadiness)
        : null
    const verdict = ranked?.verdict ?? null
    if (verdict?.kind === 'blocked') {
      return buildPtyTerminalWaitBlockedResult(handle, condition, pty, verdict.reason)
    }
    if (ranked?.ready) {
      return buildPtyTerminalWaitResult(handle, condition, pty)
    }
    const effectiveTimeoutMs =
      remaining ??
      (typeof options?.timeoutMs === 'number' && options.timeoutMs > 0
        ? options.timeoutMs
        : condition === 'tui-idle'
          ? TUI_IDLE_DEFAULT_TIMEOUT_MS
          : 0)
    const { promise, resolve, reject } = Promise.withResolvers<RuntimeTerminalWaitResult>()
    const waiter: TerminalWaiter = {
      handle,
      ptyId: pty.ptyId,
      condition,
      resolve,
      reject,
      timeout: null,
      cancelIdlePoll: null,
      abortCleanup: null,
      ...(options?.launchReadiness ? { launchReadiness: true } : {}),
      ...(gjcLaunch ? { gjcLaunch } : {}),
      ...(options?.acceptsMidTurnInput ? { acceptsMidTurnInput: true } : {}),
      ...(options?.outlivesRenderer ? { outlivesRenderer: true } : {})
    }
    if (!this.waiters.bindAbort(waiter, options?.signal)) {
      throw new Error('request_aborted')
    }
    if (effectiveTimeoutMs > 0) {
      waiter.timeout = setTimeout(() => this.waiters.reject(waiter, 'timeout'), effectiveTimeoutMs)
    }
    this.waiters.add(waiter)
    if (gjcLaunch) {
      this.polls.start(waiter, pty)
    } else if (verdict) {
      // Ready previews can precede idle OSC titles; keep polling both.
      this.polls.start(waiter, pty, verdict)
      const paneAgent = this.deps.getPaneAgent(pty.ptyId)
      if (shouldProbeVisibleScreen(paneAgent, pty, outputClockOf(this.deps, pty), waitText)) {
        this.deps.startVisibleReadProbe(waiter, effectiveTimeoutMs, paneAgent)
      }
    }
    return promise
  }
}
