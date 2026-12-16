import type { UISlice, UISliceSet } from './ui-slice-contract'

export function createUsageUnitLabelActions(
  set: UISliceSet
): Pick<UISlice, 'statusBarUsageUnitLabelHidden' | 'setStatusBarUsageUnitLabelHidden'> {
  return {
    statusBarUsageUnitLabelHidden: false,
    setStatusBarUsageUnitLabelHidden: (hidden) => {
      window.api.ui.set({ statusBarUsageUnitLabelHidden: hidden }).catch(console.error)
      set({ statusBarUsageUnitLabelHidden: hidden })
    }
  }
}
