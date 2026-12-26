import React, { useContext } from 'react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { normalizeUsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { hasUsageData } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { AccountUsageList, UnlistedAccountUsage } from '../accounts/AccountUsageList'
import { ProviderUsageHeader } from '../accounts/ProviderUsageHeader'
import { UsageProviderRefreshContext } from './UsageRefreshButton'
import { ProviderLetterBadge, ProviderSegment } from './StatusBarProviderSegment'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from '../composition/status-bar-context-menu-policy'
import { useUsageAfterReset } from './useResetCountdownClock'
import { canRefreshProviderUsage } from './usage-row-actions'
import { appStoreActions } from '@/store/actions'
import { isUsageDialogTarget, useStatusBarMenuFocusHandoff } from './status-bar-menu-handoff'

export function ProviderDetailsMenu({
  provider,
  iconOnly = false,
  ariaLabel,
  topContent,
  open,
  onOpenChange,
  children,
  asSubmenu = false,
  triggerContent,
  trigger,
  signedOut = false,
  dialog
}: {
  provider: ProviderRateLimits | null
  iconOnly?: boolean
  ariaLabel: string
  topContent?: React.ReactNode
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** The accounts; without them the provider's own reading fills the panel. */
  children?: React.ReactNode
  // Drill into this provider from UsageRosterPanel using a full-width trigger row.
  asSubmenu?: boolean
  triggerContent?: React.ReactNode
  trigger?: React.ReactElement
  /** The account in use needs a sign-in, so there is nothing to show as Used or Left. */
  signedOut?: boolean
  /** Rendered outside the submenu content so a confirmation opened from the row stays mounted. */
  dialog?: React.ReactNode
}): React.JSX.Element {
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction
  const usagePercentageDisplay = normalizeUsagePercentageDisplay(
    useAppStoreKey('usagePercentageDisplay')
  )
  const menuFocusHandoff = useStatusBarMenuFocusHandoff()
  const refreshContext = useContext(UsageProviderRefreshContext)
  const { limits: chipLimits } = useUsageAfterReset(asSubmenu ? null : provider)

  const handleOpenChange = (nextOpen: boolean): void => {
    if (nextOpen) {
      menuFocusHandoff.reset()
      recordFeatureInteraction('usage-tracking')
    }
    onOpenChange?.(nextOpen)
  }

  const providerRefresh =
    provider &&
    refreshContext &&
    canRefreshProviderUsage(provider.provider) &&
    !provider.usageMetadata?.unverifiableOwner &&
    !provider.usageMetadata?.ownerNotSetUp
      ? () => refreshContext.onRefreshProvider(provider.provider)
      : undefined
  const isRefreshing =
    provider && refreshContext ? refreshContext.isProviderRefreshing(provider.provider) : false

  const panelBody = (
    <>
      {topContent}
      {provider ? (
        <ProviderUsageHeader
          p={provider}
          onRefresh={providerRefresh}
          isRefreshing={isRefreshing}
          hideToggle={signedOut || (!children && !hasUsageData(provider))}
        />
      ) : children ? (
        <DropdownMenuSeparator />
      ) : null}
      {children ??
        (provider ? (
          <AccountUsageList readings={[provider]} display={usagePercentageDisplay}>
            <UnlistedAccountUsage limits={provider} showResetCredits />
          </AccountUsageList>
        ) : null)}
    </>
  )

  if (asSubmenu) {
    return (
      <DropdownMenuSub open={open} onOpenChange={handleOpenChange}>
        <DropdownMenuSubTrigger className="w-full items-center gap-3 px-3.5 py-2.5">
          {triggerContent}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent
          {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
          collisionPadding={{ top: 8, bottom: 32, left: 8, right: 8 }}
          scrollable
          className="flex w-[508px] max-w-(--radix-dropdown-menu-content-available-width) flex-col"
          onInteractOutside={(event) => {
            if (isUsageDialogTarget(event.target)) {
              event.preventDefault()
            }
          }}
        >
          {panelBody}
        </DropdownMenuSubContent>
        {dialog}
      </DropdownMenuSub>
    )
  }

  return (
    <DropdownMenu open={open} onOpenChange={handleOpenChange} modal={false}>
      <DropdownMenuTrigger asChild>
        {trigger ?? (
          <button
            type="button"
            className="inline-flex items-center cursor-pointer rounded px-1 py-0.5 hover:bg-accent/70"
            aria-label={ariaLabel}
          >
            {!chipLimits ? null : iconOnly ? (
              <ProviderLetterBadge p={chipLimits} />
            ) : (
              <ProviderSegment p={chipLimits} display={usagePercentageDisplay} />
            )}
          </button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
        side="top"
        align="start"
        sideOffset={8}
        className="w-[440px] max-w-[calc(100vw-1rem)]"
        onInteractOutside={(event) => {
          if (isUsageDialogTarget(event.target)) {
            event.preventDefault()
          }
        }}
        onPointerDownOutside={(event) => {
          if (isUsageDialogTarget(event.target)) {
            event.preventDefault()
            return
          }
          menuFocusHandoff.onPointerDownOutside()
        }}
        onCloseAutoFocus={menuFocusHandoff.onCloseAutoFocus}
      >
        {panelBody}
      </DropdownMenuContent>
      {dialog}
    </DropdownMenu>
  )
}
