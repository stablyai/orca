import React, { useId, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { AccountPicker, type AccountPickerHandle } from './accounts/AccountPicker'
import { getUsageRowProviderName } from './usage/usage-chip-title'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from './composition/status-bar-context-menu-policy'
import { StatusBarUsageEmptyCta } from './usage/StatusBarUsageEmptyCta'
import { StatusBarUsageChangeNotices } from './usage/StatusBarUsageChangeNotices'
import { isUsageDialogTarget } from './usage/ProviderDetailsMenu'
import { isUsageOptionsMenuTarget } from './usage/UsageOptionsMenu'
import {
  ClippedRowProviderSegment,
  ProviderSegment,
  isUsageUrgent
} from './usage/StatusBarProviderSegment'
import { UsageOverflowChip } from './usage/usage-overflow-chip'
import { getUsageChipDescription } from './usage/UsageErrorAlert'
import {
  USAGE_ROW_LEVELS,
  chooseUsageRowLayout,
  type UsageChipFacts,
  type UsageRowLayout
} from './composition/status-bar-usage-collapse'
import { useUsageRowWidths } from './composition/use-usage-row-widths'
import { UsageUnitLabel, usageChipShowsPercentage } from './usage/usage-unit-label'
import type { useStatusBarController } from './composition/use-status-bar-controller'

type StatusBarController = NonNullable<ReturnType<typeof useStatusBarController>>

type Provider = StatusBarController['rosterProviders'][number]['provider']

function isPickerInteraction(target: EventTarget | null): boolean {
  return (
    isUsageDialogTarget(target) ||
    isUsageOptionsMenuTarget(target) ||
    (target instanceof Element && target.closest('[data-usage-trigger]') !== null)
  )
}

export function StatusBarUsageArea({
  controller
}: {
  controller: StatusBarController
}): React.JSX.Element {
  const t = useTranslate()
  const [usageAreaRef, usageWidths] = useUsageRowWidths()
  const {
    anyFetching,
    anyVisible,
    handleRefresh,
    handleUsageMenuOpenChange,
    hasVisibleUsageMeters,
    isEmptyUsageState,
    isRefreshing,
    remoteOwner,
    rosterProviders,
    showEmptyUsageCta,
    statusBarUsageMode,
    usageSurface,
    usageMenuFocusHandoff,
    usageMenuOpen,
    usagePercentageDisplay
  } = controller
  const levelMode = (level: number) =>
    USAGE_ROW_LEVELS[level]?.tightestOnly ? 'compact' : statusBarUsageMode
  const chipFacts: UsageChipFacts[] = rosterProviders.map((p) => ({
    provider: p.provider,
    urgent: isUsageUrgent(p),
    percentage: [
      usageChipShowsPercentage(p, levelMode(0), t),
      usageChipShowsPercentage(p, levelMode(1), t),
      usageChipShowsPercentage(p, levelMode(2), t)
    ]
  }))
  const usageLayout: UsageRowLayout = usageWidths
    ? chooseUsageRowLayout(usageWidths, chipFacts)
    : { level: 0, collapsed: [] }
  const usageMode = levelMode(usageLayout.level)
  const usageCompact = USAGE_ROW_LEVELS[usageLayout.level]?.compact ?? false
  const shownProviders = rosterProviders.filter((p) => !usageLayout.collapsed.includes(p.provider))
  const hiddenProviders = rosterProviders.filter((p) => usageLayout.collapsed.includes(p.provider))
  const showUnitLabel = shownProviders.some((p) => usageChipShowsPercentage(p, usageMode, t))
  const pickerId = useId()
  const pickerRef = useRef<HTMLDivElement>(null)
  const actions = useRef<AccountPickerHandle>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [selectedProvider, setSelectedProvider] = useState<Provider>()
  const title = t('auto.components.status.bar.UsageRosterPanel.title', 'Usage')
  function focusPicker(): void {
    if (!window.matchMedia('(pointer: coarse)').matches && actions.current?.focusSearch()) {
      return
    }
    pickerRef.current?.focus({ preventScroll: true })
  }
  const triggerProps = (provider?: Provider): React.ComponentProps<'button'> => ({
    type: 'button',
    'aria-haspopup': 'dialog',
    'aria-controls': usageMenuOpen ? pickerId : undefined,
    'aria-expanded': usageMenuOpen && selectedProvider === provider,
    className:
      'inline-flex items-center rounded -mx-1 px-1 py-0.5 hover:bg-accent aria-expanded:bg-accent focus-visible:outline-1 focus-visible:outline-ring',
    onClick(event) {
      const cleared = actions.current?.clearSearch()
      triggerRef.current = event.currentTarget
      if (usageMenuOpen && (provider === undefined || selectedProvider === provider) && !cleared) {
        handleUsageMenuOpenChange(false)
        return
      }
      setSelectedProvider(provider ?? rosterProviders[0]?.provider)
      if (usageMenuOpen) {
        focusPicker()
      } else {
        handleUsageMenuOpenChange(true)
      }
    }
  })
  // Why the setting, not usageMode: the measured gap and label must not depend on the layout choice.
  const compactBar = statusBarUsageMode === 'compact'

  // Why: usage gives way first, but keeps enough width to stay clickable; its popover holds
  // every provider. Its form is chosen from widths measured off-layout (see useUsageRowWidths).
  return (
    <div
      ref={usageAreaRef}
      data-usage-area=""
      className={cn(
        'relative flex flex-1 items-center overflow-clip [overflow-clip-margin:3px] text-[11px]',
        hasVisibleUsageMeters ? 'min-w-16' : 'min-w-0'
      )}
    >
      <div data-usage-row="" className="flex shrink-0 items-center gap-3">
        {isEmptyUsageState ? (
          showEmptyUsageCta ? (
            <StatusBarUsageEmptyCta remoteOwner={remoteOwner} />
          ) : null
        ) : usageSurface === 'menu' ? (
          <StatusBarUsageChangeNotices hasVisibleUsageMeters={hasVisibleUsageMeters}>
            <Popover open={usageMenuOpen} onOpenChange={handleUsageMenuOpenChange}>
              <PopoverAnchor asChild>
                <div
                  data-usage-trigger=""
                  role="group"
                  className={cn('inline-flex items-center px-1', compactBar ? 'gap-3.5' : 'gap-3')}
                  aria-label={title}
                  title={remoteOwner?.label}
                >
                  {showUnitLabel || rosterProviders.length === 0 ? (
                    <button {...triggerProps()} aria-label={title}>
                      {showUnitLabel ? (
                        <UsageUnitLabel display={usagePercentageDisplay} />
                      ) : (
                        <span className="text-muted-foreground">{title}</span>
                      )}
                    </button>
                  ) : null}
                  {shownProviders.map((p) => (
                    <button
                      key={p.provider}
                      {...triggerProps(p.provider)}
                      data-usage-provider={p.provider}
                      aria-label={getUsageChipDescription(p, t) ?? undefined}
                    >
                      <span className="sr-only">{getUsageRowProviderName(p)}</span>
                      <ClippedRowProviderSegment
                        p={p}
                        compact={usageCompact}
                        display={usagePercentageDisplay}
                        mode={usageMode}
                        barMode={statusBarUsageMode}
                        hostLabel={remoteOwner?.label}
                      />
                    </button>
                  ))}
                  {hiddenProviders.length > 0 ? (
                    <button
                      {...triggerProps(hiddenProviders[0]?.provider)}
                      aria-label={t(
                        'auto.components.status.bar.StatusBar.hiddenUsageProviders',
                        'Also: {{value0}}',
                        {
                          value0: hiddenProviders
                            .map((p) => getUsageChipDescription(p, t) ?? getUsageRowProviderName(p))
                            .join(', ')
                        }
                      )}
                    >
                      <UsageOverflowChip
                        hidden={hiddenProviders}
                        providerCount={rosterProviders.length}
                        display={usagePercentageDisplay}
                        hostLabel={remoteOwner?.label}
                      />
                    </button>
                  ) : null}
                </div>
              </PopoverAnchor>
              <PopoverContent
                {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
                id={pickerId}
                ref={pickerRef}
                aria-label={title}
                side="top"
                align="start"
                sideOffset={8}
                collisionPadding={{ top: 8, bottom: 32, left: 8, right: 8 }}
                tone="panel"
                className="@container/picker flex w-[480px] max-w-[calc(100vw-1rem)] max-h-(--radix-popover-content-available-height) flex-col"
                onOpenAutoFocus={(event) => {
                  event.preventDefault()
                  focusPicker()
                }}
                onEscapeKeyDown={(event) => {
                  if (actions.current?.clearSearch()) {
                    event.preventDefault()
                    focusPicker()
                  }
                }}
                onInteractOutside={(event) => {
                  if (isPickerInteraction(event.target)) {
                    event.preventDefault()
                  }
                }}
                onPointerDownOutside={(event) => {
                  if (isPickerInteraction(event.target)) {
                    event.preventDefault()
                    return
                  }
                  usageMenuFocusHandoff.onPointerDownOutside()
                }}
                onCloseAutoFocus={(event) => {
                  usageMenuFocusHandoff.onCloseAutoFocus(event)
                  if (
                    !event.defaultPrevented &&
                    triggerRef.current?.isConnected &&
                    (document.activeElement === document.body ||
                      (event.target instanceof Node &&
                        event.target.contains(document.activeElement)))
                  ) {
                    event.preventDefault()
                    triggerRef.current.focus({ preventScroll: true })
                  }
                }}
              >
                <AccountPicker
                  ref={actions}
                  key={controller.usageMachine.shownHostId}
                  controller={controller}
                  provider={selectedProvider}
                  onProviderChange={setSelectedProvider}
                />
              </PopoverContent>
            </Popover>
          </StatusBarUsageChangeNotices>
        ) : null}
        {anyVisible && !isEmptyUsageState && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                data-usage-refresh=""
                onClick={handleRefresh}
                disabled={isRefreshing}
                className="p-0.5 rounded hover:bg-accent text-muted-foreground hover:text-foreground transition-colors disabled:opacity-40"
                aria-label={t(
                  'auto.components.status.bar.StatusBar.3325d996cb',
                  'Refresh rate limits'
                )}
              >
                <RefreshCw
                  size={11}
                  className={isRefreshing || anyFetching ? 'animate-spin' : ''}
                />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={6}>
              {t('auto.components.status.bar.StatusBar.c8857b40f7', 'Refresh usage data')}
            </TooltipContent>
          </Tooltip>
        )}
      </div>
      {hasVisibleUsageMeters ? (
        // Why: every chip in every form, never shown and never changed by the layout choice.
        <div
          aria-hidden="true"
          inert
          className="pointer-events-none invisible absolute left-0 top-0 flex w-max items-center"
        >
          <span data-measure-unit="" className="inline-flex">
            <UsageUnitLabel display={usagePercentageDisplay} />
          </span>
          {rosterProviders.flatMap((p) =>
            USAGE_ROW_LEVELS.map((level, index) => (
              <span
                key={`${p.provider}-${index}`}
                data-measure-chip={p.provider}
                data-measure-level={index}
                className="inline-flex"
              >
                <ProviderSegment
                  p={p}
                  compact={level.compact}
                  display={usagePercentageDisplay}
                  mode={levelMode(index)}
                  barMode={statusBarUsageMode}
                  hostLabel={remoteOwner?.label}
                  countdownActive={false}
                  measuring
                />
              </span>
            ))
          )}
          <span data-measure-more="" className="inline-flex">
            <UsageOverflowChip
              hidden={[]}
              providerCount={rosterProviders.length}
              display={usagePercentageDisplay}
            />
          </span>
        </div>
      ) : null}
    </div>
  )
}
