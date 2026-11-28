/** Reasons the compact settings drawer closes; `pick` keeps the picking action's own token. */
export type SettingsNavDrawerCloseReason = 'escape' | 'close' | 'scrim' | 'pick' | 'navigation'

export type SettingsFocusChain = readonly (() => SettingsFocusCandidate | null)[]

export type SettingsFocusCandidate = {
  element: HTMLElement
  /** Scroll the candidate into view when focusing it (only the compact back row asks for this). */
  reveal?: boolean
}

export type SettingsFocusReadiness = 'drawerOpen' | 'drawerClosed' | 'contentInteractive'

/**
 * Imperative handle the compact shell registers on the interaction controller so page-level
 * handlers (Escape, the search shortcut, deep links, guarded picks) can coordinate with it.
 * Null while Settings is wide or unmounted is never assumed: every method is a no-op in wide mode.
 */
export type SettingsNavDrawerHandle = {
  isCompact: () => boolean
  isOpen: () => boolean
  /** Starts a new action (new authority) and returns its token. */
  beginAction: () => number
  isCurrent: (token: number) => boolean
  /** Calls `listener` when `token` is retired by newer authority; returns an unsubscribe. */
  onTokenRetired: (token: number, listener: () => void) => () => void
  close: (reason: SettingsNavDrawerCloseReason, options?: { owner?: number }) => void
  requestSearchFocus: () => void
  requestFocus: (
    chain: SettingsFocusChain,
    options: { token: number; ready?: SettingsFocusReadiness }
  ) => void
  pickChain: () => SettingsFocusChain
}
