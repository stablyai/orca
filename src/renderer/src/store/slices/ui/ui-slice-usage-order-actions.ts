import { normalizeUsageOrder } from '../../../../../shared/agent-usage/display/usage-order'
import type { AppStoreSet } from '../../types'
import type { UISlice } from './ui-slice-contract'

/** Default and setter for the order usage providers show in. */
export function createUsageOrderActions(
  set: AppStoreSet
): Pick<UISlice, 'usageOrder' | 'setUsageOrder'> {
  return {
    usageOrder: null,
    setUsageOrder: (order) => {
      // Why: "Fixed order" with nothing listed must read as automatic, as the saved value does.
      const usageOrder = normalizeUsageOrder(order)
      window.api.ui.set({ usageOrder }).catch(console.error)
      set({ usageOrder })
    }
  }
}
