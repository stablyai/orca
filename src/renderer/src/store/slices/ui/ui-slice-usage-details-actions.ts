import {
  DEFAULT_USAGE_DETAILS_VIEW,
  normalizeUsageDetailsView
} from '../../../../../shared/agent-usage/display/usage-details-view'
import type { UISlice } from './ui-slice-contract'
import type { AppStoreSet } from '../../types'

export function createUsageDetailsViewActions(
  set: AppStoreSet
): Pick<UISlice, 'usageDetailsView' | 'setUsageDetailsView'> {
  return {
    usageDetailsView: DEFAULT_USAGE_DETAILS_VIEW,
    setUsageDetailsView: (view) => {
      const usageDetailsView = normalizeUsageDetailsView(view)
      window.api.ui.set({ usageDetailsView }).catch(console.error)
      set({ usageDetailsView })
    }
  }
}
