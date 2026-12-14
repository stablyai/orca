import type {
  UsageKeyImportOutcome,
  UsageKeysImportParams
} from '../../../shared/rpc-contract/accounts/account-roster-import-params'
import { saveMiniMaxApiKeyIfAbsent } from '../../minimax/minimax-api-key-store'
import { saveZcodePlanApiKeyIfAbsent } from '../../zcode/zcode-plan-api-key-store'

export type StaticUsageKeySlot = {
  saveIfAbsent: (
    apiKey: string
  ) => Promise<{ status: 'added' | 'occupied'; protection: string | null }>
  invalidateCache: () => void
}

export const createHostUsageKeySlots = (rateLimits: {
  invalidateMiniMaxCredentialState: () => void
  invalidateZcodeCredentialState: () => void
}): { minimax: StaticUsageKeySlot; zcodePlan: StaticUsageKeySlot } => ({
  minimax: {
    saveIfAbsent: saveMiniMaxApiKeyIfAbsent,
    invalidateCache: () => rateLimits.invalidateMiniMaxCredentialState()
  },
  zcodePlan: {
    saveIfAbsent: saveZcodePlanApiKeyIfAbsent,
    invalidateCache: () => rateLimits.invalidateZcodeCredentialState()
  }
})

/** Create-only serialized import of MiniMax and Z.AI API keys without triggering usage refreshes. */
export async function importUsageKeysV1(
  usageKeys: UsageKeysImportParams,
  deps: { hasUsagePoller: boolean; minimax?: StaticUsageKeySlot; zcodePlan?: StaticUsageKeySlot }
): Promise<{ minimax?: UsageKeyImportOutcome; zcodePlan?: UsageKeyImportOutcome }> {
  const run = async (
    apiKey: string | null | undefined,
    slot: StaticUsageKeySlot | undefined
  ): Promise<UsageKeyImportOutcome | undefined> => {
    if (!apiKey) {
      return undefined
    }
    if (!deps.hasUsagePoller || !slot) {
      return { status: 'skipped', reason: 'noUsagePoller' }
    }
    try {
      const res = await slot.saveIfAbsent(apiKey)
      if (res.status === 'occupied') {
        return { status: 'kept', protection: res.protection, reason: 'occupied' }
      }
      slot.invalidateCache()
      return { status: 'added', protection: res.protection }
    } catch {
      return { status: 'failed', reason: 'providerFailed' }
    }
  }
  const minimax = await run(usageKeys.minimaxApiKey, deps.minimax)
  const zcodePlan = await run(usageKeys.zcodePlanApiKey, deps.zcodePlan)
  return { ...(minimax ? { minimax } : {}), ...(zcodePlan ? { zcodePlan } : {}) }
}
