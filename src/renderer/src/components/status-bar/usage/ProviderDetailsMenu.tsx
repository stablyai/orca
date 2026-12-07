import React, { createContext, useContext, useRef } from 'react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useAppStore } from '../../../store'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { normalizeUsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { ProviderPanel } from './provider-usage-panel'
import { UsageRefreshButton } from './UsageRefreshButton'
import { getProviderDisplayName } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { ProviderIdentityCard } from '../accounts/ProviderIdentityCard'
import { UsageDisplayToggle } from './usage-meter'
import { ProviderLetterBadge, ProviderSegment } from './StatusBarProviderSegment'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from '../composition/status-bar-context-menu-policy'
import { canRefreshProviderUsage } from './usage-row-actions'
import { UsageRowGroup, type UsageRowParts } from './UsageRowGroup'

export function isUsageDialogTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest('[data-slot="dialog-content"], [data-slot="dialog-overlay"]') !== null
  )
}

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
  submenuRow,
  trigger,
  accountLabel,
  panelFooter,
  usageSignInHint,
  accountStatus,
  dialog,
  variant = 'default'
}: {
  provider: ProviderRateLimits | null
  iconOnly?: boolean
  ariaLabel: string
  topContent?: React.ReactNode
  open?: boolean
  onOpenChange?: (open: boolean) => void
  children?: React.ReactNode
  /** Drill into this provider from UsageRosterPanel: the row and its actions, always together. */
  submenuRow?: UsageRowParts
  trigger?: React.ReactElement
  accountLabel?: string
  accountStatus?: React.ReactNode
  panelFooter?: React.ReactNode
  usageSignInHint?: string
  /** Rendered outside the submenu content so a confirmation opened from the row stays mounted. */
  dialog?: React.ReactNode
  variant?: 'default' | 'account'
}): React.JSX.Element {
  const recordFeatureInteraction = useAppStore((s) => s.recordFeatureInteraction)
  const usagePercentageDisplay = normalizeUsagePercentageDisplay(
    useAppStore((s) => s.usagePercentageDisplay)
  )
  const menuFocusHandoff = useStatusBarMenuFocusHandoff()
  const refreshContext = useContext(UsageProviderRefreshContext)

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
        <div className="p-2">
          {variant === 'account' ? (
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
          ) : (
            <ProviderPanel
              p={provider}
              usagePercentageDisplay={usagePercentageDisplay}
              headerAction={<UsageDisplayToggle asMenuItem />}
              refreshButton={
                providerRefresh ? (
                  <UsageRefreshButton
                    providerName={getProviderDisplayName(provider.provider)}
                    isRefreshing={isRefreshing}
                    onRefresh={providerRefresh}
                  />
                ) : undefined
              }
            />
          )}
        </div>
      ) : null}
      {children ? (
        <>
          {/* Why: the account card is already bordered, so a rule under it is redundant. */}
          {variant === 'account' && provider ? null : <DropdownMenuSeparator />}
          {children}
        </>
      ) : null}
    </>
  )

  if (submenuRow) {
    return (
      <UsageRowGroup providerKey={submenuRow.providerKey} actions={submenuRow.actions} hasChevron>
        <DropdownMenuSub open={open} onOpenChange={handleOpenChange}>
          <DropdownMenuSubTrigger
            data-usage-row-item=""
            variant="roster-row"
            className="w-full items-center"
          >
            {submenuRow.content}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent
            {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
            collisionPadding={{ top: 8, bottom: 32, left: 8, right: 8 }}
            scrollable
            className="w-[440px] max-w-[calc(100vw-1rem)]"
            onInteractOutside={(event) => {
              if (isUsageDialogTarget(event.target)) {
                event.preventDefault()
              }
            }}
          >
            {panelBody}
          </DropdownMenuSubContent>
          {/* Why inside the group: a dialog opened from the row returns focus through it. */}
          {dialog}
        </DropdownMenuSub>
      </UsageRowGroup>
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
            {!provider ? null : iconOnly ? (
              <ProviderLetterBadge p={provider} />
            ) : (
              <ProviderSegment p={provider} display={usagePercentageDisplay} />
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

export function useStatusBarMenuFocusHandoff(): {
  reset: () => void
  onPointerDownOutside: () => void
  onCloseAutoFocus: (event: Event) => void
} {
  const skipCloseAutoFocusRef = useRef(false)
  return {
    reset: () => {
      skipCloseAutoFocusRef.current = false
    },
    onPointerDownOutside: () => {
      skipCloseAutoFocusRef.current = true
    },
    onCloseAutoFocus: (event) => {
      if (!skipCloseAutoFocusRef.current) {
        return
      }
      skipCloseAutoFocusRef.current = false
      // Why: Radix trigger restoration steals the first click from surfaces such as xterm.
      event.preventDefault()
    }
  }
}
