import type { BridgeNavigateBackOutcome } from '../host-bridge/bridge-host-contract'

/** A page under another screen may still be finishing something; only the one in front moves the app's stack. */
export const frontPageNavigation = (page: {
  isFocused: () => boolean
  open: (href: string, replace: boolean) => void
  back: () => BridgeNavigateBackOutcome
}) => ({
  onNavigate: (href: string, replace: boolean): void => {
    if (page.isFocused()) {
      page.open(href, replace)
    }
  },
  onNavigateBack: (): BridgeNavigateBackOutcome =>
    page.isFocused() ? page.back() : 'nothing-to-pop'
})
