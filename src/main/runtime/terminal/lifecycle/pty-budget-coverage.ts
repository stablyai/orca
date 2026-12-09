import type {
  PtyRegistrationClaim,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'
import type { PtyIncarnationId } from '../../../../shared/terminal/pty/lifecycle/pty-incarnation'
import { RuntimeTerminalWorkerModelWait } from './terminal-worker-model-wait'
import { bindPtyRegistrationToken } from './pty-registration-claim'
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
  private readonly budgetProcesses = new BotBudgetTerminalProcessSources(this.runtimeId)

  protected abstract endBotTerminalBudgetWork(
    sourceIds: readonly string[],
    observedAt?: number
  ): Promise<void>

  activeBotBudgetTerminalSource(
    ptyId: string,
    incarnationId: string | null | undefined
  ): string | null {
    const pty = this.ptysById.get(ptyId)
    if (!pty || pty.incarnationId !== (incarnationId ?? null)) {
      return botBudgetTerminalProcessSource(ptyId, incarnationId)
    }
    const verdict = this.getPtyLivenessVerdict(ptyId)
    if (
      !pty.connected &&
      verdict?.status === 'exited' &&
      verdict.incarnationId === (incarnationId ?? undefined)
    ) {
      return null
    }
    return this.budgetProcesses.of(pty, this.getPtyLifecycleGeneration(pty.ptyId))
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
