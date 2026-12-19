import { normalizeUsageMachine } from '../../../../../shared/agent-usage/display/usage-machine'
import {
  DEFAULT_USAGE_ORDER,
  normalizeUsageOrder
} from '../../../../../shared/agent-usage/display/usage-order'
import type { UISlice, UISliceSet } from './ui-slice-contract'

/** Defaults and setters for which machine's usage shows, and in what order. */
export function createUsagePreferenceActions(
  set: UISliceSet
): Pick<UISlice, 'usageMachine' | 'setUsageMachine' | 'usageOrder' | 'setUsageOrder'> {
  return {
    usageMachine: null,
    setUsageMachine: (machine) => {
      const usageMachine = normalizeUsageMachine(machine)
      window.api.ui.set({ usageMachine }).catch(console.error)
      set({ usageMachine })
    },
    usageOrder: DEFAULT_USAGE_ORDER,
    setUsageOrder: (usageOrder) => {
      window.api.ui.set({ usageOrder }).catch(console.error)
      set({ usageOrder })
    }
  }
}

/** Persisted machine and order, normalized for hydration. */
export function hydrateUsagePreferences(ui: {
  usageMachine?: unknown
  usageOrder?: unknown
}): Pick<UISlice, 'usageMachine' | 'usageOrder'> {
  return {
    usageMachine: normalizeUsageMachine(ui.usageMachine),
    usageOrder: normalizeUsageOrder(ui.usageOrder)
  }
}
