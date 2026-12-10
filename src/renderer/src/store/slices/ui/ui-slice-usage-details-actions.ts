import {
  DEFAULT_USAGE_DETAILS_VIEW,
  normalizeUsageDetailsView
} from '../../../../../shared/agent-usage/display/usage-details-view'
import type { UISlice, UISliceSet } from './ui-slice-contract'

export function createUsageDetailsViewActions(
  set: UISliceSet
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
