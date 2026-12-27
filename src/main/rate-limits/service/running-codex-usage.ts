import type { CodexRolloutRateLimitsSnapshot } from '#shared/agent-hook-listener/providers/codex/codex-turn-transcript'
import type { UsageReadingAccount } from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { LiveUsageAccountResolver } from '../../providers/accounts/provider-live-usage-accounts'
import { mapCodexRpcRateLimits } from '../providers/codex/codex-rpc-rate-limit-mapper'
import type { CodexRateWindowSnapshot } from '../providers/codex/codex-rate-limit-window-classification'
import type { ProviderUsageGate } from './provider-usage-gate'
import type { UsageReadingHistory } from './usage-reading-history'

/** Limits a running Codex told Orca with an answer, and the folder it runs in. */
export type RunningCodexReport = {
  home: string
  limits: CodexRolloutRateLimitsSnapshot
  /** When Codex got them. */
  readAt: number
  /** When that Codex began; undefined when unknown. */
  startedAt: number | undefined
  env?: NodeJS.ProcessEnv
}

type LoginProof = (login: {
  accountId: string | null
  home: string
  startedAt: number | undefined
  env: NodeJS.ProcessEnv
}) => Promise<boolean>

const windowOf = (
  window: CodexRolloutRateLimitsSnapshot['primary']
): CodexRateWindowSnapshot | null =>
  window
    ? {
        usedPercent: window.usedPercent,
        windowDurationMins: window.minutes,
        resetsAt: window.resetsAt
      }
    : null

/** Keeps what running Codex chats and terminals report; it never asks the provider. */
export class RunningCodexUsage {
  resolveAccount: LiveUsageAccountResolver = () => undefined
  /** Whether a folder still holds that slot's login, asked of the disk. */
  holdsLogin: LoginProof = async () => false
  private proofs = Promise.resolve()

  constructor(
    private readonly deps: {
      gate: ProviderUsageGate
      history: UsageReadingHistory
      isStopped: () => boolean
    }
  ) {}

  record(report: RunningCodexReport): void {
    const account = this.resolveAccount('codex', report.home)
    if (!account || !this.deps.gate.isEnabled('codex')) {
      return
    }
    // One after the other, so an earlier report never lands on a later one.
    this.proofs = this.proofs.then(() =>
      this.recordProven(report, account.account, account.credentialRevision).catch(
        (error: unknown) =>
          console.warn('[rate-limits] Failed to read the login behind a Codex report:', error)
      )
    )
  }

  private async recordProven(
    { home, limits, readAt, startedAt, env = process.env }: RunningCodexReport,
    account: UsageReadingAccount,
    credentialRevision: number | string
  ): Promise<void> {
    if (!(await this.holdsLogin({ accountId: account.accountId, home, startedAt, env }))) {
      return
    }
    const current = this.resolveAccount('codex', home)
    if (
      this.deps.isStopped() ||
      current?.account.accountId !== account.accountId ||
      current.credentialRevision !== credentialRevision
    ) {
      return
    }
    this.deps.history.record({
      ...mapCodexRpcRateLimits({
        rateLimits: { primary: windowOf(limits.primary), secondary: windowOf(limits.secondary) }
      }),
      updatedAt: readAt,
      usageMetadata: { readingAccount: account }
    })
  }
}
