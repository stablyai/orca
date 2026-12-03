export type HostSidebarVisibilityInput = {
  showSidebar: boolean
  detailHasContent: boolean
  foldSidebarWidth: number | null
  sidebarOpen: boolean
  autoCollapseOnSelect: boolean
}

export type HostSidebarVisibility = {
  visible: boolean
  canHideManually: boolean
  canAutoCollapseOnSelect: boolean
  canReveal: boolean
}

/** Resolves wide-layout sidebar visibility, collapse triggers, and reveal affordance from layout and fold state. */
export function resolveHostSidebarVisibility({
  showSidebar,
  detailHasContent,
  foldSidebarWidth,
  sidebarOpen,
  autoCollapseOnSelect
}: HostSidebarVisibilityInput): HostSidebarVisibility {
  const pinnedByFold = foldSidebarWidth !== null
  const canHideManually = showSidebar && detailHasContent && !pinnedByFold
  const canAutoCollapseOnSelect = showSidebar && !pinnedByFold && autoCollapseOnSelect
  const visible = showSidebar && (sidebarOpen || !detailHasContent || pinnedByFold)
  return {
    visible,
    canHideManually,
    canAutoCollapseOnSelect,
    canReveal: showSidebar && !visible
  }
}

export type HostSidebarSettingAvailabilityInput = {
  isWideLayout: boolean
  isTabletLayout: boolean
  isTabletScreen: boolean
  hasFoldDivision: boolean
  autoCollapseEnabled: boolean
}

/** Shows the sidebar auto-collapse toggle only on wide/tablet/foldable devices, or when already enabled so folded cover screens can still turn it off. */
export function shouldShowHostSidebarAutoCollapseSetting({
  isWideLayout,
  isTabletLayout,
  isTabletScreen,
  hasFoldDivision,
  autoCollapseEnabled
}: HostSidebarSettingAvailabilityInput): boolean {
  return isWideLayout || isTabletLayout || isTabletScreen || hasFoldDivision || autoCollapseEnabled
}
