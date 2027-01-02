import type {
  RuntimeTerminalWait,
  RuntimeTerminalWaitBlockedReason
} from '#shared/terminal/runtime/runtime-terminal-contracts'
import { LazyRuntimeTerminalWait } from '../../construction/lazy-runtime-terminal-io'
import {
  awaitsTerminalLaunchPaint,
  hasTerminalCommandPainted
} from '../input/terminal-command-paint-record'
import type { TerminalInput, TerminalInputDeps } from '../input/terminal-input-contract'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { settlesForMidTurnInput } from './terminal-delivery-refusal'
import { TUI_IDLE_POLL_INTERVAL_MS } from './terminal-idle-policy'
import {
  buildPtyTerminalWaitBlockedResult,
  buildPtyTerminalWaitExitError,
  buildPtyTerminalWaitResult
} from './terminal-wait-results'
import { readTerminalWaitText } from './terminal-wait-tail-state'
import type { TerminalWaiter } from './terminal-waiter'
import { evaluateTuiIdle, type TuiIdleVerdict } from './tui-idle-evidence'
import { ptyTuiIdleEvidence } from './tui-idle-evidence-source'
import { TuiIdleVisibleReadProbe } from './tui-idle-visible-read-probe'

type WaitOptions = Parameters<TerminalInput['waitForTerminal']>[1]

/** Waits for a terminal's process to end or its agent to rest, and settles them when either happens. */
export class TerminalWaits {
  readonly terminalWait: LazyRuntimeTerminalWait

  constructor(private readonly deps: TerminalInputDeps) {
    this.terminalWait = createTerminalWait(deps)
  }

  wait(handle: string, options?: WaitOptions): Promise<RuntimeTerminalWait> {
    if (options?.gjcLaunch) {
      return this.terminalWait.wait(handle, options)
    }
    // A slept agent waits as an idle one rather than waking for a read.
    const slept = this.deps.resume().sleptAgentWakes.wait(handle, options)
    if (slept) {
      return slept
    }
    // A saved pane main holds with no terminal yet starts first (once, shared).
    const starting = this.deps
      .queries()
      .restoredHandlePanes.start(handle, { ...options, passive: true })
    return starting
      ? this.waitForStartedPane(handle, starting, options)
      : this.waitForRunningTerminal(handle, options)
  }

  probeResult(
    handle: string,
    blockedReason: RuntimeTerminalWaitBlockedReason | null
  ): RuntimeTerminalWait {
    const { pty } = this.deps.records.getTerminalPtyForHandle(handle)
    return blockedReason
      ? buildPtyTerminalWaitBlockedResult(handle, 'tui-idle', pty, blockedReason)
      : buildPtyTerminalWaitResult(handle, 'tui-idle', pty)
  }

  settleOnExit(pty: RuntimePtyWorktreeRecord, ptyId: string): void {
    const { terminalWaiters } = this.deps.records
    this.deps.mail().deliveryRecheck.clear(ptyId)
    this.deps.mail().antigravityMailDismissals.forget(ptyId)
    for (const waiter of terminalWaiters.forPty(ptyId)) {
      if (waiter.condition === 'exit') {
        terminalWaiters.resolve(waiter, buildPtyTerminalWaitResult(waiter.handle, 'exit', pty))
      } else {
        // A dead process never rests, so its poll would only spin until the timeout.
        terminalWaiters.remove(waiter)
        waiter.reject(buildPtyTerminalWaitExitError(pty))
      }
    }
  }

  settleOnIdleTitle(pty: RuntimePtyWorktreeRecord, ptyId: string): void {
    const waiters = this.deps.records.terminalWaiters
      .forPty(ptyId)
      .filter((waiter) => waiter.condition === 'tui-idle' && !waiter.gjcLaunch)
    if (waiters.length === 0) {
      return
    }
    // A title is weak proof: it cannot see a dialog the tail cut off, so anything less waits for a screen poll.
    const evidence = ptyTuiIdleEvidence(this.deps.agents.tuiIdleEvidenceSource, pty, () =>
      readTerminalWaitText(pty)
    )
    let standardVerdict: TuiIdleVerdict | undefined
    let launchVerdict: TuiIdleVerdict | undefined
    for (const waiter of waiters) {
      const verdict = waiter.launchReadiness
        ? (launchVerdict ??= evaluateTuiIdle({ ...evidence, launchReadiness: true }))
        : (standardVerdict ??= evaluateTuiIdle(evidence))
      this.settleOnVerdict(waiter, verdict, pty, ptyId)
    }
  }

  private settleOnVerdict(
    waiter: TerminalWaiter,
    verdict: TuiIdleVerdict,
    pty: RuntimePtyWorktreeRecord,
    ptyId: string
  ): void {
    const { records, agents } = this.deps
    if (verdict.kind === 'blocked') {
      records.terminalWaiters.resolve(
        waiter,
        buildPtyTerminalWaitBlockedResult(waiter.handle, 'tui-idle', pty, verdict.reason)
      )
    } else if (
      verdict.kind === 'ready-strong' ||
      (waiter.acceptsMidTurnInput &&
        settlesForMidTurnInput(verdict, ptyId, agents.tuiIdleEvidenceSource))
    ) {
      records.terminalWaiters.resolve(
        waiter,
        buildPtyTerminalWaitResult(waiter.handle, 'tui-idle', pty)
      )
    }
  }

  private waitForStartedPane(
    handle: string,
    starting: Promise<string>,
    options: WaitOptions
  ): Promise<RuntimeTerminalWait> {
    const startedAt = Date.now()
    return starting.then(async (target) => {
      // The start spent part of the caller's deadline.
      const timeoutMs = options?.timeoutMs
      const left = timeoutMs && timeoutMs > 0 ? timeoutMs - (Date.now() - startedAt) : timeoutMs
      if (timeoutMs && timeoutMs > 0 && left !== undefined && left <= 0) {
        throw new Error('timeout')
      }
      return {
        ...(await this.waitForRunningTerminal(target, { ...options, timeoutMs: left })),
        handle
      }
    })
  }

  private waitForRunningTerminal(
    handle: string,
    options: WaitOptions
  ): Promise<RuntimeTerminalWait> {
    const condition = options?.condition ?? 'exit'
    const timeoutMs = options?.timeoutMs
    const deadline = timeoutMs && timeoutMs > 0 ? Date.now() + timeoutMs : null
    const settled = this.terminalWait.wait(handle, options)
    if (condition !== 'exit') {
      return settled
    }
    // Agent Sleep's stop ends the process, not the agent: the handle waits on as a slept agent.
    return settled.then(
      (result) =>
        (result.status === 'exited' &&
          this.deps.resume().sleptAgentWakes.wait(handle, {
            condition,
            signal: options?.signal,
            ...(deadline === null ? {} : { timeoutMs: Math.max(1, deadline - Date.now()) })
          })) ||
        result
    )
  }
}

function createTerminalWait({
  mainSurfaces,
  records,
  ptyHost,
  output,
  screens,
  agents,
  queries
}: TerminalInputDeps): LazyRuntimeTerminalWait {
  const evidence = agents.tuiIdleEvidenceSource
  const visibleReadProbe = new TuiIdleVisibleReadProbe({
    readTerminal: (handle, opts, providerSnapshot) =>
      queries().readTerminal(handle, opts, providerSnapshot),
    getPty: (ptyId) => records.ptysById.get(ptyId),
    waiters: records.terminalWaiters,
    evidence
  })
  return new LazyRuntimeTerminalWait(
    {
      ...evidence,
      getTerminalPty: (handle, condition) =>
        condition === 'exit'
          ? records.getExitWaitPtyForHandle(handle)
          : records.getTerminalPtyForHandle(handle),
      exitUnsettled: (pty) =>
        pty.lastExitCode === null &&
        mainSurfaces.bindsUnendedTerminal(pty.ptyId, ptyHost.ptyLiveness.tracked(pty.ptyId)),
      startVisibleReadProbe: (waiter, waiterTimeoutMs, agent) =>
        visibleReadProbe.start(waiter, waiterTimeoutMs, agent)
    },
    records.terminalWaiters,
    {
      ...evidence,
      intervalMs: TUI_IDLE_POLL_INTERVAL_MS,
      getOutputSequence: (ptyId) => output.getPtyOutputSequence(ptyId),
      stillNamesPty: (handle, pty) => records.getLivePtyForHandle(handle)?.pty === pty,
      reject: (waiter, code) => records.terminalWaiters.reject(waiter, code),
      getForegroundProcess: (ptyId) => ptyHost.ptyController?.getForegroundProcess(ptyId) ?? null,
      hasCommandPainted: (ptyId) => hasTerminalCommandPainted(records.ptysById.get(ptyId) ?? {}),
      awaitsLaunchPaint: (ptyId) => awaitsTerminalLaunchPaint(records.ptysById.get(ptyId) ?? {}),
      // Main's own model, so a poll never costs a provider round trip.
      readVisibleScreen: (ptyId) =>
        screens.headlessTerminals.has(ptyId)
          ? screens.terminalScreens
              .readModelVisible(ptyId)
              .then((screen) => screen?.lines.join('\n') ?? null)
          : null,
      resolve: (waiter, result) => records.terminalWaiters.resolve(waiter, result),
      requestReattachedRepaint: (ptyId) => agents.reattachedAgentStatus.requestRepaint(ptyId),
      confirmRestTitle: (ptyId, agent) =>
        agents.launchedAgentForegrounds.confirmRestTitle(ptyId, agent)
    }
  )
}
