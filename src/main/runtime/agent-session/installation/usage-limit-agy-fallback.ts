import { rateLimitShowsRoom } from '../../../../shared/agent-usage/rate-limits/rate-limit-spent-windows'
import type { AntigravityAccountService } from '../../../antigravity/native-account-service'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AdditionalFallbackSource } from './usage-limit-account-fallback'
import { getAntigravityAccountService } from '../../../antigravity/native-account-host'
import { AGY_HOST_SELECTION } from '../../../antigravity/agy-account-selection'
import { savedChatAuthUsesAgyLogin } from '../../../antigravity/antigravity-chat-route'
import { antigravitySignInHoldsNativeLogin } from '../../../antigravity/antigravity-chat-sign-in'
import { storedAntigravityReading } from '../../../antigravity/native-account-usage-schema'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { RateLimitService } from '../../../rate-limits/service/rate-limit-service'

const TARGET = { runtime: 'host', wslDistro: null } as const
const MAX_READING_AGE_MS = 5 * 60_000

export function createAgyFallbackSource(deps: {
  service?: () => Promise<AntigravityAccountService>
  now?: () => number
  settings: () => Pick<
    GlobalSettings,
    | 'antigravityChatAuth'
    | 'nativeChatUsageLimitAccountFallback'
    | 'nativeChatAutoContinueAfterUsageLimit'
  >
  rateLimits: () => RateLimitService | null
  launchUsesSavedAccounts: (record: AgentSessionRecord) => Promise<boolean>
}) {
  const hitAt = new Map<string, number>()
  const noteHit = (record: AgentSessionRecord, cut: { turnEndedAt?: number; fence?: number }) => {
    const launched = record.launchedAccount
    if (
      record.provider === 'antigravity' &&
      cut.turnEndedAt !== undefined &&
      launched?.fence === cut.fence &&
      launched?.accountId
    ) {
      hitAt.set(launched.accountId, Math.max(hitAt.get(launched.accountId) ?? 0, cut.turnEndedAt))
    }
  }
  const prepare = async (record: AgentSessionRecord): Promise<AdditionalFallbackSource | null> => {
    const settings = deps.settings()
    if (
      !savedChatAuthUsesAgyLogin(settings.antigravityChatAuth) ||
      antigravitySignInHoldsNativeLogin() ||
      !(await deps.launchUsesSavedAccounts(record))
    ) {
      return null
    }
    const service = await (deps.service?.() ?? getAntigravityAccountService(TARGET))
    const selection = await service.readSelection()
    const selectedId = selection.selectedAccountId
    if (
      !selectedId ||
      AGY_HOST_SELECTION.target() !== selectedId ||
      record.launchedAccount?.accountId !== selectedId
    ) {
      return null
    }
    const auth = JSON.stringify(settings.antigravityChatAuth)
    const config = JSON.stringify(settings.nativeChatUsageLimitAccountFallback)
    const allowed = () =>
      deps.settings().nativeChatAutoContinueAfterUsageLimit === true &&
      !antigravitySignInHoldsNativeLogin() &&
      JSON.stringify(deps.settings().antigravityChatAuth) === auth &&
      JSON.stringify(deps.settings().nativeChatUsageLimitAccountFallback) === config
    const snapshot = await service.runPromptFreeUsageOp(async ({ store }) => store.read())
    if (!snapshot || snapshot.selectedAccountId !== selectedId) {
      return null
    }
    for (const id of hitAt.keys()) {
      if (!snapshot.accounts.some((a) => a.id === id)) {
        hitAt.delete(id)
      }
    }
    return {
      selectedId,
      accounts: snapshot.accounts.map(({ id }) => ({ id })),
      maxReadingAgeMs: MAX_READING_AGE_MS,
      read: async (id) => {
        const account = snapshot.accounts.find((a) => a.id === id)
        const reading = account && storedAntigravityReading(account, TARGET)
        return reading?.usageMetadata?.account?.id === id &&
          reading.updatedAt > (hitAt.get(id) ?? 0)
          ? reading
          : null
      },
      apply: async (id) => {
        const candidate = snapshot.accounts.find((a) => a.id === id)
        if (!candidate || !allowed()) {
          return false
        }
        let outgoing: string | null | undefined
        try {
          await service.selectAccount(
            id,
            (previous) => {
              outgoing = previous
            },
            {
              selectedAccountId: selectedId,
              candidateUpdatedAt: candidate.updatedAt,
              stillAllowed: (latestCandidate) => {
                const latest = storedAntigravityReading(latestCandidate, TARGET)
                const captured = storedAntigravityReading(candidate, TARGET)
                return (
                  allowed() &&
                  latest !== null &&
                  captured !== null &&
                  JSON.stringify(latest) === JSON.stringify(captured) &&
                  latest.status === 'ok' &&
                  rateLimitShowsRoom(latest) &&
                  !latest.buckets?.some((bucket) => bucket.usedPercent >= 100) &&
                  latest.updatedAt > (hitAt.get(id) ?? 0) &&
                  latest.updatedAt <= (deps.now?.() ?? Date.now()) &&
                  (deps.now?.() ?? Date.now()) -
                    (storedAntigravityReading(candidate, TARGET)?.updatedAt ?? 0) <=
                    MAX_READING_AGE_MS
                )
              }
            }
          )
          AGY_HOST_SELECTION.prepared({ key: id, target: id })
          return true
        } finally {
          if (outgoing !== undefined) {
            void deps
              .rateLimits()
              ?.refreshForAntigravityAccountChange(TARGET, { outgoingAccountId: outgoing })
              .catch(() => {})
          }
        }
      }
    }
  }
  return { prepare, noteHit }
}
