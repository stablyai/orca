import { DEFAULT_USAGE_ORDER } from '../../../../../shared/agent-usage/display/usage-order'
import type { AppStoreSet } from '../../types'
import type { UISlice } from './ui-slice-contract'

/** Default and setter for the order usage providers show in. */
export function createUsageOrderActions(
  set: AppStoreSet
): Pick<UISlice, 'usageOrder' | 'setUsageOrder'> {
  return {
    usageOrder: DEFAULT_USAGE_ORDER,
    setUsageOrder: (usageOrder) => {
      window.api.ui.set({ usageOrder }).catch(console.error)
      set({ usageOrder })
    }
  }
}
