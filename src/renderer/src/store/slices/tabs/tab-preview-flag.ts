// Main stores isPreview only when true; frame-owned saves must omit false or mutate main’s model.

import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'

export function createdTabPreviewFlag(isPreview: boolean | undefined): Pick<Tab, 'isPreview'> {
  return isPreview ? { isPreview: true } : {}
}

export function withPreviewEnded(tab: Tab): Tab {
  if (!('isPreview' in tab)) {
    return tab
  }
  const { isPreview: _ended, ...rest } = tab
  return rest
}
