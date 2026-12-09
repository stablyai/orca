import type { RuntimeTerminalSummary } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import type {
  PtyRegistrationClaim,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'
import type { PtyIncarnationId } from '../../../../shared/terminal/pty/lifecycle/pty-incarnation'
import { RuntimeTerminalWorkerModelWait } from './terminal-worker-model-wait'
import { bindPtyRegistrationToken, certifyPtyRegistrationReplyExit } from './pty-registration-claim'
import {
  botBudgetTerminalProcessSource,
  BotBudgetTerminalProcessSources
} from '../../bot-budget-terminal-source'

type BudgetExit = {
  processSource?: string
  launchToken: string | null
  claim?: PtyRegistrationClaim
  incarnationId: string | null
  observedAt: number
}

export abstract class RuntimePtyBudgetCoverage extends RuntimeTerminalWorkerModelWait {
  private readonly listedBudgetProcesses = new WeakMap<RuntimeTerminalSummary, string | null>()
  private readonly budgetProcesses = new BotBudgetTerminalProcessSources(this.runtimeId)

  protected abstract endBotTerminalBudgetWork(
    sourceIds: readonly string[],
    observedAt?: number
  ): Promise<void>

  activeBotBudgetTerminalSource(
    ptyId: string,
    incarnationId: string | null | undefined,
    listed?: RuntimeTerminalSummary
  ): string | null {
    if (listed && this.listedBudgetProcesses.has(listed)) {
      return this.listedBudgetProcesses.get(listed) ?? null
    }
    const pty = this.ptysById.get(ptyId)
    const verdict = this.getPtyLivenessVerdict(ptyId)
    if (
      verdict?.status === 'exited' &&
      verdict.incarnationId === (incarnationId ?? undefined) &&
      (!pty || !pty.connected || pty.incarnationId !== (incarnationId ?? null))
    ) {
      return null
    }
    if (!pty || pty.incarnationId !== (incarnationId ?? null)) {
      return botBudgetTerminalProcessSource(ptyId, incarnationId)
    }
    return this.budgetProcesses.of(pty, this.getPtyLifecycleGeneration(pty.ptyId))
  }

  protected override captureBudgetTerminal(
    terminal: RuntimeTerminalSummary
  ): RuntimeTerminalSummary {
    if (terminal.ptyId) {
      this.listedBudgetProcesses.set(
        terminal,
        this.activeBotBudgetTerminalSource(terminal.ptyId, terminal.incarnationId)
      )
    }
    return terminal
  }

  protected captureBotBudgetTerminalExit(
    pty: RuntimePtyWorktreeRecord | undefined,
    ptyId: string,
    incarnationId?: string
  ): BudgetExit {
    const claim = this.pendingPtyRegistrationIncarnations.get(ptyId)
    return {
      ...(pty
        ? { processSource: this.budgetProcesses.of(pty, this.getPtyLifecycleGeneration(ptyId)) }
        : {}),
      launchToken: claim?.launchToken ?? pty?.launchToken ?? null,
      incarnationId: incarnationId ?? claim?.incarnationId ?? pty?.incarnationId ?? null,
      claim,
      observedAt: Date.now()
    }
  }

  bindPtyRegistrationLaunchToken(
    ptyId: string,
    incarnationId: PtyIncarnationId | undefined,
    launchToken: string | undefined
  ): void {
    const claim = bindPtyRegistrationToken(
      this.pendingPtyRegistrationIncarnations.get(ptyId),
      incarnationId,
      launchToken
    )
    if (claim) {
      this.noteBotBudgetRegistrationClaim(claim)
    }
  }

  settlePtyRegistrationReplyExit(
    claim: PtyRegistrationClaim | undefined,
    result: PtySpawnResult | null
  ): void {
    const certified = certifyPtyRegistrationReplyExit(claim, result, Date.now())
    if (certified) {
      this.noteBotBudgetRegistrationClaim(certified)
    }
  }

  protected override noteBotBudgetRegistrationClaim(claim: PtyRegistrationClaim): void {
    if (claim.launchToken && claim.certifiedExit) {
      void this.endBotTerminalBudgetWork(
        [`terminal-token:${claim.launchToken}`],
        claim.certifiedExit.observedAt
      )
    }
  }

  protected async noteBotBudgetTerminalExit(
    pty: BudgetExit,
    panes: ReadonlySet<string>,
    certified: boolean
  ): Promise<void> {
    if (!certified) {
      return
    }
    if (pty.claim) {
      pty.claim.certifiedExit = { incarnationId: pty.incarnationId, observedAt: pty.observedAt }
    }
    const sources = [...panes].map((pane) => `terminal-pane:${pane}`)
    if (pty.processSource) {
      sources.push(pty.processSource)
    }
    if (pty.launchToken) {
      sources.push(`terminal-token:${pty.launchToken}`)
    }
    await this.endBotTerminalBudgetWork(sources, pty.observedAt)
  }
}
