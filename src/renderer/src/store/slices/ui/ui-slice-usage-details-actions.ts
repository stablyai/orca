import {
  DEFAULT_USAGE_DETAILS_VIEW,
  normalizeUsageDetailsView
} from '../../../../../shared/agent-usage/display/usage-details-view'
import type { UISlice, UISliceSet } from './ui-slice-contract'

export function createUsageDetailsViewActions(
  set: UISliceSet
): Pick<UISlice, 'usageDetailsView' | 'usageDetailsViewByAgent' | 'setUsageDetailsViewForAgent'> {
  return {
    usageDetailsView: DEFAULT_USAGE_DETAILS_VIEW,
    usageDetailsViewByAgent: {},
    setUsageDetailsViewForAgent: (provider, view) => {
      if (!provider) {
        return
      }
      const normalized = normalizeUsageDetailsView(view)
      set((state) => ({
        usageDetailsViewByAgent: { ...state.usageDetailsViewByAgent, [provider]: normalized }
      }))
      window.api.ui
        .set({ usageDetailsViewByAgent: { [provider]: normalized } })
        .catch(console.error)
    }
  }
}
