import React, { createContext, useContext, useRef } from 'react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useAppStoreKey } from '@/store/use-app-store-keys'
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
import { useTranslate } from '@/i18n/use-translate'
import { toast } from 'sonner'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store'
import { hasSameRemoteAntigravitySyncTargets } from '@/store/slices/ui/remote-antigravity-usage-toggle-sync'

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
  asSubmenu = false,
  triggerContent,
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
  variant?: 'default' | 'account'
}): React.JSX.Element {
  const t = useTranslate()
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction
  const toggleStatusBarItem = appStoreActions.toggleStatusBarItem
  const shownInStatusBar = useAppStoreKey('statusBarItems', (items) =>
    provider ? items.includes(provider.provider) : false
  )
  const usagePercentageDisplay = normalizeUsagePercentageDisplay(
    useAppStoreKey('usagePercentageDisplay')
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
      {/* Why: the Appearance switch is hard to find from here, where people look to hide a provider. */}
      {provider && shownInStatusBar ? (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() => {
              const item = provider.provider
              const hiddenFrom = useAppStore.getState()
              toggleStatusBarItem(item)
              toast(
                t(
                  'auto.components.status.bar.ProviderDetailsMenu.hiddenToast',
                  '{{provider}} hidden from the status bar',
                  { provider: getProviderDisplayName(item) }
                ),
                {
                  description: t(
                    'auto.components.status.bar.ProviderDetailsMenu.hiddenToastHint',
                    'Turn it back on in Settings → Appearance → Status bar.'
                  ),
                  action: {
                    label: t('common.undo', 'Undo'),
                    onClick: () => {
                      const current = useAppStore.getState()
                      if (current.statusBarItems.includes(item)) {
                        return
                      }
                      // Why: the Antigravity toggle also syncs to the focused remote host; after a focus switch Undo would re-enable it on the wrong host.
                      if (
                        item === 'antigravity' &&
                        !hasSameRemoteAntigravitySyncTargets(hiddenFrom, current)
                      ) {
                        return
                      }
                      toggleStatusBarItem(item)
                    }
                  }
                }
              )
            }}
          >
            {t(
              'auto.components.status.bar.ProviderDetailsMenu.hideFromStatusBar',
              'Hide from status bar'
            )}
          </DropdownMenuItem>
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
