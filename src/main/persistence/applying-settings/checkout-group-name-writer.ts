import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import {
  type CheckoutGroupDisplayNameUpdate,
  withCheckoutGroupDisplayName
} from '../../../shared/project/grouping/checkout-group-display-names'
import type { Store } from '../loading-store/store'

export function createCheckoutGroupNameWriter(
  store: Pick<Store, 'getSettings' | 'updateSettingsAndFlush'>
) {
  // Every window writes the same map. Read it only after the previous save commits or rolls back.
  const writes = new Map<string, Promise<void>>()
  return (update: CheckoutGroupDisplayNameUpdate): Promise<void> =>
    runKeyedSerializedOperation(writes, 'checkoutGroupDisplayNames', async () => {
      const checkoutGroupDisplayNames = withCheckoutGroupDisplayName(
        store.getSettings().checkoutGroupDisplayNames,
        update
      )
      if (checkoutGroupDisplayNames) {
        await store.updateSettingsAndFlush({ checkoutGroupDisplayNames }, { notifyListeners: true })
      }
    })
}
