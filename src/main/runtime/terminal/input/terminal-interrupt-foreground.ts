import { recognizeAgentProcess } from '../../../../shared/agent-status/process/agent-process-recognition'
import { sharedPromiseSettlementWaiters } from '../../../../shared/concurrency/promise-settlement-waiters'
import { isTerminalForegroundObservation } from '../../../../shared/terminal/pty/lifecycle/terminal-foreground-observation'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'

type ForegroundProbe = ReturnType<NonNullable<RuntimePtyController['inspectProcess']>>

export class TerminalInterruptForeground {
  private readonly pending = new WeakMap<RuntimePtyWorktreeRecord, ForegroundProbe>()

  async matches(
    controller: RuntimePtyController | null,
    pty: RuntimePtyWorktreeRecord,
    incarnationId: string,
    agent: 'claude' | 'codex',
    signal: AbortSignal
  ): Promise<boolean> {
    const { ptyId } = pty
    if (signal.aborted || !controller?.supportsForegroundObservation?.(ptyId)) {
      return false
    }
    let probe = this.pending.get(pty)
    if (!probe) {
      const started = controller.inspectProcess?.(ptyId, {
        foregroundOnly: true,
        expectedIncarnationId: incarnationId
      })
      if (!started) {
        return false
      }
      probe = started.finally(() => this.pending.delete(pty))
      this.pending.set(pty, probe)
    }
    const result = await sharedPromiseSettlementWaiters(probe)
      .wait({ timeoutMs: 2_000, signal })
      .catch(() => null)
    const evidence = result?.foregroundObservation
    return (
      isTerminalForegroundObservation(evidence) &&
      evidence.verdict === 'observed' &&
      evidence.ptyId === ptyId &&
      evidence.ptyIncarnationId === incarnationId &&
      evidence.foregroundKind === 'non-shell' &&
      recognizeAgentProcess(evidence.processName)?.agent === agent
    )
  }
}
