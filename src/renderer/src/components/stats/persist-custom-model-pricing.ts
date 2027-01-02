import {
  normalizeCustomModelPricingEntries,
  type CustomModelPricingEntry
} from '#shared/agent-usage/pricing/custom-model-pricing'
import { appStoreActions } from '@/store/actions'

export async function persistCustomModelPricing(
  previous: CustomModelPricingEntry[],
  nextEntries: CustomModelPricingEntry[],
  persist: typeof appStoreActions.updateSettingsOrThrow,
  callbacks: {
    onStart: () => void
    onSuccess: () => void
    onError: () => void
    onConflict: () => void
    onFinish: () => void
  }
): Promise<void> {
  callbacks.onStart()
  try {
    // Serialize editor windows and compare inside the lock, before replacing the list.
    const write = async (): Promise<boolean> => {
      const latest = normalizeCustomModelPricingEntries(
        (await window.api.settings.get()).customModelPricing
      )
      if (JSON.stringify(latest) !== JSON.stringify(previous)) {
        return false
      }
      await persist({ customModelPricing: nextEntries })
      return true
    }
    // Web clients on non-secure origins lack Web Locks. Still check the saved
    // baseline on every write, and refresh it when a peer has changed the list.
    const applied = await (navigator.locks
      ? navigator.locks.request('orca.customModelPricing', write)
      : write())
    if (applied) {
      callbacks.onSuccess()
    } else {
      await appStoreActions.fetchSettings({ deferOwnerWorktreeVisibilityDefaults: true })
      callbacks.onConflict()
    }
  } catch {
    callbacks.onError()
  } finally {
    callbacks.onFinish()
  }
}
