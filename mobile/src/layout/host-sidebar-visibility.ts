export type HostSidebarVisibilityInput = {
  showSidebar: boolean
  detailCanCollapse: boolean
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

/** Only workspace session routes mount MobileSessionHeader's Show sidebar control. */
export function isHostSessionRoute(segments: readonly string[], worktreeId: string): boolean {
  return (
    segments.length === 4 &&
    segments[0] === 'h' &&
    segments[1] === '[hostId]' &&
    segments[2] === 'session' &&
    segments[3] === '[worktreeId]' &&
    worktreeId.length > 0
  )
}

/** Resolves wide-layout sidebar visibility, collapse triggers, and reveal affordance from layout and fold state. */
export function resolveHostSidebarVisibility({
  showSidebar,
  detailCanCollapse,
  foldSidebarWidth,
  sidebarOpen,
  autoCollapseOnSelect
}: HostSidebarVisibilityInput): HostSidebarVisibility {
  const pinnedByFold = foldSidebarWidth !== null
  const canHideManually = showSidebar && detailCanCollapse && !pinnedByFold
  const canAutoCollapseOnSelect = showSidebar && !pinnedByFold && autoCollapseOnSelect
  const visible = showSidebar && (sidebarOpen || !detailCanCollapse || pinnedByFold)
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
