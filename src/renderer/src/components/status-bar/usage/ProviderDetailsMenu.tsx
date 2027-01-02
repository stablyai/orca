import React, { createContext, useContext } from 'react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { normalizeUsagePercentageDisplay } from '#shared/agent-usage/display/usage-percentage-display'
import { hasUsageData } from '#shared/agent-usage/display/usage-provider-windows'
import { ProviderPanel } from './provider-usage-panel'
import { ProviderIdentityCard } from '../accounts/ProviderIdentityCard'
import { ProviderUsageHeader } from '../accounts/ProviderUsageHeader'
import { keepPressOnItem } from '../accounts/keep-press-on-item'
import { InlineUsageSkeleton } from './InlineProviderUsage'
import { ProviderLetterBadge, ProviderSegment } from './StatusBarProviderSegment'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from '../composition/status-bar-context-menu-policy'
import { useUsageAfterReset } from './useResetCountdownClock'
import { canRefreshProviderUsage } from './usage-row-actions'
import { appStoreActions } from '@/store/actions'
import { isUsageDialogTarget, useStatusBarMenuFocusHandoff } from './status-bar-menu-handoff'

export type UsageProviderRefresh = {
  onRefreshProvider: (provider: ProviderRateLimits['provider']) => void
  isProviderRefreshing: (provider: ProviderRateLimits['provider']) => boolean
}

export const UsageProviderRefreshContext = createContext<UsageProviderRefresh | null>(null)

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
  accountLabel,
  panelFooter,
  usageSignInHint,
  accountStatus,
  dialog,
  hasSavedLimits,
  singleAccount = false,
  variant = 'default'
}: {
  provider: ProviderRateLimits | null
  iconOnly?: boolean
  ariaLabel: string
  topContent?: React.ReactNode
  open?: boolean
  onOpenChange?: (open: boolean) => void
  children?: React.ReactNode
  // Drill into this provider from UsageRosterPanel using a full-width trigger row.
  asSubmenu?: boolean
  triggerContent?: React.ReactNode
  trigger?: React.ReactElement
  accountLabel?: string
  accountStatus?: React.ReactNode
  panelFooter?: React.ReactNode
  usageSignInHint?: string
  /** Rendered outside the submenu content so a confirmation opened from the row stays mounted. */
  dialog?: React.ReactNode
  hasSavedLimits?: boolean
  singleAccount?: boolean
  variant?: 'default' | 'account' | 'limits'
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
      {provider && variant === 'limits' ? (
        <ProviderUsageHeader
          p={provider}
          onRefresh={providerRefresh}
          isRefreshing={isRefreshing}
          hasSavedLimits={hasSavedLimits}
        />
      ) : provider && variant === 'account' ? (
        <div className="p-2">
          <ProviderIdentityCard
            p={provider}
            accountLabel={accountLabel}
            footer={panelFooter}
            usageSignInHint={usageSignInHint}
            statusContent={accountStatus}
            usagePercentageDisplay={usagePercentageDisplay}
            onRefresh={providerRefresh}
            isRefreshing={isRefreshing}
            inMenu
          />
        </div>
      ) : provider ? (
        <>
          <ProviderUsageHeader
            p={provider}
            onRefresh={providerRefresh}
            isRefreshing={isRefreshing}
          />
          <div className="@container max-h-[min(400px,50vh)] min-h-0 overflow-y-auto px-2.5 py-1 scrollbar-sleek">
            {provider.status === 'fetching' && !hasUsageData(provider) ? (
              <InlineUsageSkeleton />
            ) : (
              <ProviderPanel
                p={provider}
                compact
                usagePercentageDisplay={usagePercentageDisplay}
                usageSignInHint={usageSignInHint}
                className={isRefreshing ? 'animate-pulse motion-reduce:animate-none' : undefined}
              />
            )}
          </div>
        </>
      ) : null}
      {children ? (
        <>
          {/* Why: the account card is already bordered, so a rule under it is redundant. */}
          {variant !== 'default' && provider ? null : <DropdownMenuSeparator />}
          {children}
        </>
      ) : null}
    </>
  )

  if (asSubmenu) {
    return (
      <DropdownMenuSub open={open} onOpenChange={handleOpenChange}>
        <DropdownMenuSubTrigger className="w-full items-center gap-3 px-3.5 py-2.5">
          {triggerContent}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent
          ref={keepPressOnItem}
          {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
          collisionPadding={{ top: 8, bottom: 32, left: 8, right: 8 }}
          scrollable
          className={cn(
            'max-w-(--radix-dropdown-menu-content-available-width)',
            variant === 'default'
              ? 'flex w-[392px] flex-col'
              : variant === 'limits'
                ? singleAccount
                  ? 'w-[392px]'
                  : 'w-[480px]'
                : 'w-[440px]'
          )}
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
        ref={keepPressOnItem}
        {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
        side="top"
        align="start"
        sideOffset={8}
        className={cn(
          'max-w-[calc(100vw-1rem)]',
          variant === 'limits' ? (singleAccount ? 'w-[392px]' : 'w-[480px]') : 'w-[440px]'
        )}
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
