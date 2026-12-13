import { OrcaRuntimeWithCreateAgentPromptRenderGate } from '../input/terminal-agent-prompt-render'
import type { RuntimeProviderSnapshotReadOptions } from '../output/provider-snapshot-read-options'
import type { TerminalWaiter } from './terminal-waiter'
import { VISIBLE_TERMINAL_SNAPSHOT_TIMEOUT_MS } from '../output/provider-snapshot-budget'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  detectTuiIdleBlockedReason,
  isKnownReadyPromptBody,
  isKnownReadyPromptSettled
} from './terminal-wait-detection'
import { readsTrustedScreen } from '../../agent-state-rules/agent-state-rules-engine'
import { restoreProjectedComposerDraft } from '../../../daemon/emulation/terminal-screen-projection'
import type {
  RuntimeTerminalWait,
  RuntimeTerminalWaitBlockedReason
} from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import {
  buildPtyTerminalWaitBlockedResult,
  buildPtyTerminalWaitResult
} from './terminal-wait-results'
import { outputClockOf } from './tui-idle-evidence-source'
import { hasTerminalAgentPainted, isShellInFront } from '../input/terminal-command-paint-record'
import { createSetupCompletionScanner } from '../../orchestration/workers/launch/setup-completion-signal'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
const TUI_IDLE_VISIBLE_PROBE_SETTLE_MARGIN_MS = 10
const MAX_AUTO_CLOSED_SETUPS = 100

export abstract class OrcaRuntimeWithStartTuiIdleVisibleReadProbe extends OrcaRuntimeWithCreateAgentPromptRenderGate {
  /** Setup terminals that finished with exit 0, kept so a waiter arriving after the tab closed still gets the result. */
  private readonly succeededSetupHandles = new Set<string>()

  /** Provided by the layer that closes finished Setup tabs. */
  abstract armSetupTabAutoClose(
    ptyId: string,
    completionToken: string,
    options?: { handle?: string }
  ): void
  abstract expectSetupTabAutoClose(worktreeId: string, completionToken: string): void
  abstract isSetupTabAutoCloseEnabled(): boolean

  protected rememberSucceededSetup(handle: string): void {
    this.succeededSetupHandles.delete(handle)
    this.succeededSetupHandles.add(handle)
    for (const oldest of this.succeededSetupHandles) {
      if (this.succeededSetupHandles.size <= MAX_AUTO_CLOSED_SETUPS) {
        break
      }
      this.succeededSetupHandles.delete(oldest)
    }
  }

  /** One bounded readiness read for adopted PTYs with lost metadata; later working-to-idle transitions belong to the poll. */
  protected startTuiIdleVisibleReadProbe(
    waiter: TerminalWaiter,
    waiterTimeoutMs: number,
    agent: TuiAgent | null
  ): void {
    const settleMarginMs = Math.min(
      TUI_IDLE_VISIBLE_PROBE_SETTLE_MARGIN_MS,
      Math.max(1, Math.floor(waiterTimeoutMs / 3))
    )
    const probeTimeoutMs = Math.min(
      VISIBLE_TERMINAL_SNAPSHOT_TIMEOUT_MS + settleMarginMs,
      Math.max(0, waiterTimeoutMs - settleMarginMs)
    )
    const providerTimeoutMs = Math.min(
      VISIBLE_TERMINAL_SNAPSHOT_TIMEOUT_MS,
      Math.max(0, probeTimeoutMs - settleMarginMs)
    )
    if (providerTimeoutMs < 1) {
      return
    }
    const screenRule = readsTrustedScreen(agent)
    void withTimeout(
      this.readTerminal(waiter.handle, screenRule ? { screen: true } : {}, {
        timeoutMs: providerTimeoutMs,
        retireOnTimeout: true,
        // Why: the ready banner stays in scrollback for the whole session, so
        // classifying history would call a working agent idle (#15569 review).
        visibleScreenOnly: true
      } satisfies RuntimeProviderSnapshotReadOptions),
      probeTimeoutMs,
      null
    )
      .then((projection) => {
        const pty = this.ptysById.get(waiter.ptyId)
        if (
          !projection ||
          projection.source !== 'screen' ||
          !pty ||
          !this.terminalWaiters.has(waiter)
        ) {
          return
        }
        const snapshotText = projection.tail.join('\n')
        const blockedReason = detectTuiIdleBlockedReason(snapshotText, agent, projection.tail)
        // Why the shared tier-1 rule: a probe must not settle what the live screen would refuse,
        // nor on a frame no current program painted (a reattach awaiting paint, or the shell back in front).
        const ready =
          !isShellInFront(pty) &&
          hasTerminalAgentPainted(pty, agent) &&
          (screenRule
            ? isKnownReadyPromptBody(
                snapshotText,
                agent,
                () => restoreProjectedComposerDraft(projection.tail, projection.draft),
                // Why read now: output since the probe started makes the pane clocked.
                outputClockOf(this.tuiIdleEvidenceSource, pty) !== null
              )
            : isKnownReadyPromptSettled(snapshotText))
        if (!blockedReason && !ready) {
          return
        }
        const result = blockedReason
          ? buildPtyTerminalWaitBlockedResult(waiter.handle, 'tui-idle', pty, blockedReason)
          : buildPtyTerminalWaitResult(waiter.handle, 'tui-idle', pty)
        if (waiter.cancelIdlePoll) {
          waiter.cancelIdlePoll()
        }
        this.terminalWaiters.resolve(waiter, result)
      })
      .catch(() => {})
  }

  protected buildTuiIdleProbeResult(
    handle: string,
    blockedReason: RuntimeTerminalWaitBlockedReason | null
  ): RuntimeTerminalWait {
    const { pty } = this.getTerminalPtyForHandle(handle)
    return blockedReason
      ? buildPtyTerminalWaitBlockedResult(handle, 'tui-idle', pty, blockedReason)
      : buildPtyTerminalWaitResult(handle, 'tui-idle', pty)
  }

  /** Whether the setup Orca typed into this terminal is still running: its completion token is known
   *  (none after a restart) and has not printed. Read-only, so a later completion wait still sees it. */
  isSetupTerminalRunning(handle: string): boolean {
    const ptyId = this.getTerminalPtyIdForHandle(handle)
    const completionToken = ptyId ? this.setupCompletionTokenByPtyId.get(ptyId) : undefined
    if (!ptyId || !completionToken) {
      return false
    }
    let completed = false
    createSetupCompletionScanner(completionToken, () => {
      completed = true
    }).scan(this.recentPtyOutputById.get(ptyId)?.read() ?? '')
    return !completed
  }

  async waitForSetupTerminalCompletion(
    handle: string,
    signal?: AbortSignal
  ): Promise<{ exitCode: number | null }> {
    if (this.succeededSetupHandles.has(handle)) {
      return { exitCode: 0 }
    }
    // Why: once the window adopts the setup pane, the handle names its leaf, not a pty: record.
    const ptyId = this.getTerminalPtyIdForHandle(handle)
    if (!ptyId) {
      throw new Error('terminal_handle_stale')
    }
    const completionToken = this.setupCompletionTokenByPtyId.get(ptyId)
    const exitAbort = new AbortController()
    return await new Promise<{ exitCode: number | null }>((resolve, reject) => {
      let settled = false
      let unsubscribe: (() => void) | null = null
      const onAbort = (): void => {
        fail(signal?.reason ?? new Error('request_aborted'))
      }
      const cleanup = (): void => {
        unsubscribe?.()
        exitAbort.abort()
        signal?.removeEventListener('abort', onAbort)
      }
      const finish = (exitCode: number | null): void => {
        if (settled) {
          return
        }
        settled = true
        cleanup()
        this.setupCompletionTokenByPtyId.delete(ptyId)
        resolve({ exitCode })
      }
      const fail = (error: unknown): void => {
        if (settled) {
          return
        }
        settled = true
        cleanup()
        reject(error)
      }
      if (signal?.aborted) {
        onAbort()
        return
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      const scanner = completionToken ? createSetupCompletionScanner(completionToken, finish) : null

      if (scanner) {
        unsubscribe = this.subscribeToTerminalData(ptyId, scanner.scan)
      }
      // Why: setup can finish before the observer is registered on fast local worktrees.
      const replay = this.recentPtyOutputById.get(ptyId)?.read()
      if (scanner && replay) {
        scanner.scan(replay)
      }
      if (!settled) {
        // Why outlivesRenderer: a window closing or reloading (an app quit) must not read as Setup ending.
        void this.waitForTerminal(handle, {
          condition: 'exit',
          signal: exitAbort.signal,
          outlivesRenderer: true
        })
          .then((wait) => {
            if (wait.satisfied && wait.condition === 'exit' && wait.status === 'exited') {
              finish(wait.exitCode)
            }
          })
          .catch(fail)
      }
    })
  }
}
