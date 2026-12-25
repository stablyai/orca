import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import { nearlySpentUsageLimits, type NearlySpentUsageLimit } from './usage-limit-warning-message'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'

// The floor the usage meter keeps for its own automatic reads.
const READING_MAX_AGE_MS = 5 * 60_000

/** Reads the limits a chat's next request spends, from the usage this host already tracks. */
export function createUsageLimitWarningReadings(ctx: () => StructuredAgentSessionMutationContext): {
  /** OpenCode Go is read at most once per check, however many chats ask. */
  startCheck: () => void
  /** Limits with at most `percent` left, each with a key of its own per chat and account. Null
   *  while no reading describes the chat. */
  nearlySpent: (
    sessionId: string,
    percent: number
  ) => Promise<(NearlySpentUsageLimit & { key: string })[] | null>
} {
  let openCodeGo: Promise<ProviderRateLimits | null> | undefined

  /** Null when no reading describes this chat. */
  const read = async (sessionId: string) => {
    const { store, adapter, usageLimitAutoContinue, usageLimitWarning } = ctx().deps
    const record = store.getRecord(sessionId)
    // Readings describe the logins on this host only.
    if (
      !record ||
      record.location.executionHostId !== store.hostId ||
      record.location.wslDistro !== null
    ) {
      return null
    }
    const readModel = async () => {
      const child = ctx().sessions.get(sessionId)?.child
      const options = child && (await adapter.readOptions?.({ sessionId, fence: child.fence }))
      return options?.current.model ?? record.options?.model
    }
    if (record.provider === 'opencode' || record.provider === 'opencode2') {
      // An OpenCode chat on any other provider's model doesn't spend the Go plan.
      if (!(await readModel())?.startsWith('opencode-go/')) {
        return null
      }
      const limits = await (openCodeGo ??= usageLimitWarning?.readOpenCodeGoLimits())
      return limits ? { account: 'opencode-go', limits } : null
    }
    const home = record.launchedAccount?.accountHome ?? record.accountHome
    const scope = await usageLimitAutoContinue?.accountUsage?.(record.provider, home)
    const account = scope?.account
    // With no window watching usage, nothing else asks for a first reading.
    const refresh = account?.refresh ?? scope?.bootstrap
    refresh?.(READING_MAX_AGE_MS)
    const limits = account?.read()
    return account && limits
      ? {
          account: account.key,
          limits,
          // Only Claude has a limit of its own for one model.
          model: record.provider === 'claude' ? await readModel() : undefined
        }
      : null
  }

  return {
    startCheck: () => {
      openCodeGo = undefined
    },
    nearlySpent: async (sessionId, percent) => {
      const reading = await read(sessionId)
      return reading
        ? nearlySpentUsageLimits(reading.limits, percent, ctx().now(), reading.model).map(
            (limit) => ({
              ...limit,
              key: JSON.stringify([sessionId, reading.account, limit.kind])
            })
          )
        : null
    }
  }
}
