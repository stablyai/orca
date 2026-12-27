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
import {
  buildPtyTerminalWaitBlockedResult,
  buildPtyTerminalWaitResult
} from './terminal-wait-results'
import { askingText } from './wait-text-questions'
import { outputClockOf, type TuiIdleEvidenceSource } from './tui-idle-evidence-source'
import type { RuntimeTerminalWaiterRegistry } from './terminal-waiter-registry'
import type { RuntimeTerminalRead } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { hasTerminalAgentPainted, isShellInFront } from '../input/terminal-command-paint-record'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'

const TUI_IDLE_VISIBLE_PROBE_SETTLE_MARGIN_MS = 10

export type TuiIdleVisibleReadProbeHost = {
  readTerminal(
    handle: string,
    opts: { screen?: boolean },
    providerSnapshot: RuntimeProviderSnapshotReadOptions
  ): Promise<RuntimeTerminalRead>
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  readonly waiters: Pick<RuntimeTerminalWaiterRegistry, 'has' | 'resolve'>
  readonly evidence: TuiIdleEvidenceSource
}

/** Settles a tui-idle wait from the screen a provider kept when its output never reached this process. */
export class TuiIdleVisibleReadProbe {
  constructor(private readonly host: TuiIdleVisibleReadProbeHost) {}

  /** One bounded readiness read for adopted PTYs with lost metadata; later working-to-idle transitions belong to the poll. */
  start(waiter: TerminalWaiter, waiterTimeoutMs: number, agent: TuiAgent | null): void {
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
      this.host.readTerminal(waiter.handle, screenRule ? { screen: true } : {}, {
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
        const pty = this.host.getPty(waiter.ptyId)
        if (
          !projection ||
          projection.source !== 'screen' ||
          !pty ||
          !this.host.waiters.has(waiter)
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
                askingText(() => snapshotText),
                agent,
                () => restoreProjectedComposerDraft(projection.tail, projection.draft),
                // Why read now: output since the probe started makes the pane clocked.
                outputClockOf(this.host.evidence, pty) !== null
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
        this.host.waiters.resolve(waiter, result)
      })
      .catch(() => {})
  }
}
