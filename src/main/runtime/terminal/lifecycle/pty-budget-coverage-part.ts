import type { RuntimeTerminalSummary } from '#shared/terminal/runtime/runtime-terminal-contracts'
import {
  refreshBotBudgetDispatchCoverage,
  requireBotBudgetLaunchAdmission
} from '../../bot-budget-launch-admission'
import { beginBotBudgetTerminalLaunch } from '../../bot-budget-terminal-launch'
import {
  botBudgetTerminalProcessSource,
  BotBudgetTerminalProcessSources
} from '../../bot-budget-terminal-source'
import { BotBudgetTerminalSourceEnds } from '../../bot-budget-terminal-source-ends'
import type { PtyRegistrationClaim } from '../records/runtime-terminal-state-records'
import type {
  PtyBudgetCoverage,
  PtyBudgetCoverageDeps,
  PtyBudgetExit
} from './pty-budget-coverage-contract'
import { bindPtyRegistrationToken, certifyPtyRegistrationReplyExit } from './pty-registration-claim'

export class PtyBudgetCoveragePart implements PtyBudgetCoverage {
  private readonly listedProcesses = new WeakMap<RuntimeTerminalSummary, string | null>()
  private readonly processes: BotBudgetTerminalProcessSources
  private readonly ends: BotBudgetTerminalSourceEnds

  constructor(private readonly deps: PtyBudgetCoverageDeps) {
    const { host } = deps
    this.processes = new BotBudgetTerminalProcessSources(host.runtimeId)
    this.ends = new BotBudgetTerminalSourceEnds(
      async (sourceId, now) => {
        const store = await host.openAgentSessionRecordStore()
        await store.botBudgets.endUnavailable({ sourceId, now })
      },
      (error) => console.warn('[bots] terminal budget coverage could not be settled', error)
    )
  }

  async assertLaunchAllowed(workspaceId: string): Promise<void> {
    await requireBotBudgetLaunchAdmission(this.deps.host.service, { workspaceIds: [workspaceId] })
  }

  beginLaunch(
    ...[workspaceId, sourceId, inherited]: Parameters<PtyBudgetCoverage['beginLaunch']>
  ): ReturnType<PtyBudgetCoverage['beginLaunch']> {
    return beginBotBudgetTerminalLaunch(this.deps.host.service, workspaceId, sourceId, inherited)
  }

  activeSource(
    ...[ptyId, incarnationId, listed]: Parameters<PtyBudgetCoverage['activeSource']>
  ): string | null {
    if (listed && this.listedProcesses.has(listed)) {
      return this.listedProcesses.get(listed) ?? null
    }
    const { records, ptyHost } = this.deps
    const pty = records.ptysById.get(ptyId)
    const verdict = ptyHost.getPtyLivenessVerdict(ptyId)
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
    return this.processes.of(pty, records.ptyGenerations.of(ptyId))
  }

  captureListed(terminal: RuntimeTerminalSummary): RuntimeTerminalSummary {
    if (terminal.ptyId) {
      this.listedProcesses.set(terminal, this.activeSource(terminal.ptyId, terminal.incarnationId))
    }
    return terminal
  }

  captureExit(ptyId: string, incarnationId?: string): PtyBudgetExit {
    const { records, ptyHost } = this.deps
    const pty = records.ptysById.get(ptyId)
    const claim = ptyHost.ptyRegistrationClaims.get(ptyId)
    return {
      ...(pty ? { processSource: this.processes.of(pty, records.ptyGenerations.of(ptyId)) } : {}),
      launchToken: claim?.launchToken ?? pty?.launchToken ?? null,
      incarnationId: incarnationId ?? claim?.incarnationId ?? pty?.incarnationId ?? null,
      claim,
      observedAt: Date.now()
    }
  }

  noteExit(exit: PtyBudgetExit, paneKeys: ReadonlySet<string>, certified: boolean): void {
    if (!certified) {
      return
    }
    if (exit.claim) {
      exit.claim.certifiedExit = { incarnationId: exit.incarnationId, observedAt: exit.observedAt }
    }
    const sources = [...paneKeys].map((paneKey) => `terminal-pane:${paneKey}`)
    if (exit.processSource) {
      sources.push(exit.processSource)
    }
    if (exit.launchToken) {
      sources.push(`terminal-token:${exit.launchToken}`)
    }
    // The ledger write retries on its own; a stop or pane restart must not wait for it.
    void this.ends.record(sources, exit.observedAt)
  }

  noteRegistrationClaim(claim: PtyRegistrationClaim): void {
    if (claim.launchToken && claim.certifiedExit) {
      void this.ends.record(
        [`terminal-token:${claim.launchToken}`],
        claim.certifiedExit.observedAt
      )
    }
  }

  bindRegistrationToken(
    ...[ptyId, incarnationId, launchToken]: Parameters<PtyBudgetCoverage['bindRegistrationToken']>
  ): void {
    const pending = this.deps.ptyHost.ptyRegistrationClaims.get(ptyId)
    const claim = bindPtyRegistrationToken(pending, incarnationId, launchToken)
    if (claim) {
      this.noteRegistrationClaim(claim)
    }
  }

  settleRegistrationReplyExit(
    ...[claim, result]: Parameters<PtyBudgetCoverage['settleRegistrationReplyExit']>
  ): void {
    const certified = certifyPtyRegistrationReplyExit(claim, result, Date.now())
    if (certified) {
      this.noteRegistrationClaim(certified)
    }
  }

  refreshDispatch(dispatchId: string): void {
    void refreshBotBudgetDispatchCoverage(this.deps.host.service, dispatchId).catch(
      (error: unknown) => {
        console.warn('[bots] worker budget coverage could not be refreshed', error)
      }
    )
  }
}
