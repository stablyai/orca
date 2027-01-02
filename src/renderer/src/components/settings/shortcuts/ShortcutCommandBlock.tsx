import React, { useCallback, useEffect, useId, useRef } from 'react'
import { isDigitIndexActionId } from '../../../../../shared/keybindings/definitions'
import { isKeybindingPotentialTerminalConflict } from '#shared/keybindings/effective'
import { formatKeybinding } from '../../../../../shared/keybindings/formatting'
import { isDoubleTapBinding } from '../../../../../shared/keybindings/normalization'
import type {
  KeybindingActionId,
  KeybindingDefinition,
  KeybindingInput
} from '../../../../../shared/keybindings/types'
import { cn } from '../../../lib/class-names'
import { Checkbox } from '@/components/ui/checkbox'
import { ShortcutKeyCombo } from '../../ui/ShortcutKeyCombo'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { ShortcutBindingSubRow } from './ShortcutBindingSubRow'
import { ShortcutRecorderButton } from './ShortcutRecorderButton'
import { ShortcutRowActionButtons, ShortcutRowActionsMenu } from './ShortcutRowActionsMenu'
import { ShortcutRowMessage } from './ShortcutRowMessage'
import { ShortcutRowTitle } from './ShortcutRowTitle'
import { ShortcutUnboundAction } from './ShortcutUnboundAction'
import type { ShortcutTerminalStatus } from './shortcut-terminal-status'
import { useTranslate } from '@/i18n/use-translate'

// Only these scopes are dispatched while a terminal has focus.
const TERMINAL_EXCEPTION_SCOPES = new Set(['global', 'tabs', 'terminal'])

type ShortcutCommandBlockProps = {
  item: KeybindingDefinition
  groupTitle: string
  platform: NodeJS.Platform
  effective: readonly string[]
  modified: boolean
  clearOnly: boolean
  error?: string
  warnings: readonly string[]
  terminalStatus?: ShortcutTerminalStatus
  // Only Terminal first mode offers per-shortcut exceptions.
  showTerminalException?: boolean
  terminalExceptionEnabled?: boolean
  onToggleTerminalException?: (actionId: KeybindingActionId, enabled: boolean) => void
  // Retain pre-disable bindings for one-click Enable; empty means nothing to restore.
  previousBindings: readonly string[]
  // Index being recorded, or effective.length for append; null means idle.
  recordingBindingIndex: number | null
  onStartRecordingAt: (actionId: KeybindingActionId, index: number) => void
  onAppendBinding: (actionId: KeybindingActionId) => void
  onCancelRecording: () => void
  onCapture: (actionId: KeybindingActionId, input: KeybindingInput) => void
  onClearError: (actionId: KeybindingActionId) => void
  onRemoveBindingAt: (actionId: KeybindingActionId, index: number) => void
  onResetAction: (actionId: KeybindingActionId, button: HTMLButtonElement) => void
  onDisableAction: (actionId: KeybindingActionId) => void
  onEnableAction: (actionId: KeybindingActionId) => void
}

export function ShortcutCommandBlock({
  item,
  groupTitle,
  platform,
  effective,
  modified,
  clearOnly,
  error,
  warnings,
  terminalStatus,
  showTerminalException = false,
  terminalExceptionEnabled = false,
  onToggleTerminalException,
  previousBindings,
  recordingBindingIndex,
  onStartRecordingAt,
  onAppendBinding,
  onCancelRecording,
  onCapture,
  onClearError,
  onRemoveBindingAt,
  onResetAction,
  onDisableAction,
  onEnableAction
}: ShortcutCommandBlockProps): React.JSX.Element {
  const t = useTranslate()
  const dashboardOffStatusId = useId()
  const dashboardOffLabel = t('settings.shortcuts.dashboardOff', 'Dashboard is off')
  const hasBinding = effective.length > 0
  const isMulti = !clearOnly && effective.length >= 2
  // An explicit empty override means the user turned the action off entirely.
  const isDisabled = modified && !hasBinding
  const isRecording = !clearOnly && recordingBindingIndex !== null
  const showAppendSlot = isRecording && recordingBindingIndex >= effective.length
  const isDigitIndex = isDigitIndexActionId(item.id)
  // Double taps match as app keys even in a terminal, so an exception does not control them.
  const hasNonDoubleTapBinding = effective.some((binding) => !isDoubleTapBinding(binding))
  const canEnable = isDisabled && previousBindings.length > 0
  const canAppend = !clearOnly && hasBinding && !showAppendSlot
  const canDisable = !clearOnly && hasBinding
  const hasWideActions = canAppend || modified || canDisable || isMulti
  const showNarrowMenu = !clearOnly && (hasBinding || !showAppendSlot) && hasWideActions
  const rowSurfaceRef = useRef<HTMLDivElement | null>(null)
  const addShortcutButtonRef = useRef<HTMLButtonElement | null>(null)
  const pendingMenuFallbackFocusRef = useRef(false)

  useEffect(() => {
    if (!pendingMenuFallbackFocusRef.current) {
      return
    }
    if (showNarrowMenu) {
      // Reset completed while the menu stayed mounted: disarm pending fallback focus.
      if (!modified) {
        pendingMenuFallbackFocusRef.current = false
      }
      return
    }
    pendingMenuFallbackFocusRef.current = false
    const target = addShortcutButtonRef.current
    if (!target) {
      return
    }
    const active = document.activeElement
    if (!active || active === document.body || !active.isConnected) {
      target.focus()
    }
  }, [modified, showNarrowMenu])

  const handleAppend = useCallback(() => onAppendBinding(item.id), [item.id, onAppendBinding])
  const handleMenuReset = useCallback(
    (button: HTMLButtonElement) => {
      pendingMenuFallbackFocusRef.current = true
      onResetAction(item.id, button)
    },
    [item.id, onResetAction]
  )
  const handleMenuOpen = useCallback(() => {
    pendingMenuFallbackFocusRef.current = false
  }, [])
  const handleWideMenuCloseFocus = useCallback(() => {
    const wideActionButton = rowSurfaceRef.current?.querySelector<HTMLButtonElement>(
      '[data-shortcut-wide-actions] button:not(:disabled)'
    )
    wideActionButton?.focus()
  }, [])
  const handleDisable = useCallback(() => onDisableAction(item.id), [item.id, onDisableAction])
  const handleRemovePrimary = useCallback(
    () => onRemoveBindingAt(item.id, 0),
    [item.id, onRemoveBindingAt]
  )

  const recorderFor = (binding: string | null, index: number): React.JSX.Element => (
    <ShortcutRecorderButton
      actionId={item.id}
      title={item.title}
      platform={platform}
      isDigitIndex={isDigitIndex}
      binding={binding}
      bindingIndex={index}
      bindingCount={effective.length}
      recording={recordingBindingIndex === index}
      onStartRecording={onStartRecordingAt}
      onCancelRecording={onCancelRecording}
      onCapture={onCapture}
      onClearError={onClearError}
    />
  )

  // Parent filtering already chose these rows; skip a second match that could hide them.
  return (
    <SearchableSetting
      title={item.title}
      description={t(
        'auto.components.settings.ShortcutCommandBlock.70b5d25583',
        '{{value0}} shortcut',
        { value0: groupTitle }
      )}
      keywords={[...item.searchKeywords]}
      forceVisible
      className="@container/shortcut-row flex max-w-none flex-col"
    >
      <div
        ref={rowSurfaceRef}
        className="group/shortcut -mx-2 flex flex-col gap-1 rounded-md px-2 py-1 transition-colors hover:bg-accent/40 focus-within:bg-accent/40 has-[[data-state=open]]:bg-accent/40 @max-[416px]/shortcut-row:py-1.5"
      >
        <div className="flex min-h-7 items-center gap-3 @max-[416px]/shortcut-row:flex-col @max-[416px]/shortcut-row:items-stretch @max-[416px]/shortcut-row:gap-1.5">
          <ShortcutRowTitle
            title={item.title}
            modified={modified}
            isDisabled={isDisabled}
            clearOnly={clearOnly}
            dashboardOffStatusId={dashboardOffStatusId}
            dashboardOffLabel={dashboardOffLabel}
            terminalStatus={hasBinding ? terminalStatus : undefined}
          />

          <div
            className={cn(
              'flex shrink-0 items-center gap-1 @max-[416px]/shortcut-row:w-full @max-[416px]/shortcut-row:min-w-0 @max-[416px]/shortcut-row:shrink @max-[416px]/shortcut-row:flex-nowrap @max-[416px]/shortcut-row:items-start @max-[416px]/shortcut-row:justify-end @max-[416px]/shortcut-row:empty:hidden',
              !clearOnly && !hasBinding && showAppendSlot && '@max-[416px]/shortcut-row:hidden'
            )}
          >
            {/* Show Reset for every modified action, including disabled actions; reveal controls on hover/focus. */}
            <ShortcutRowActionButtons
              actionId={item.id}
              title={item.title}
              clearOnly={clearOnly}
              dashboardOffStatusId={dashboardOffStatusId}
              dashboardOffLabel={dashboardOffLabel}
              canAppend={canAppend}
              modified={modified}
              canDisable={canDisable}
              isMulti={isMulti}
              onAppend={handleAppend}
              onResetAction={onResetAction}
              onDisable={handleDisable}
              onRemoveBindingAt={onRemoveBindingAt}
            />

            {showNarrowMenu ? (
              <ShortcutRowActionsMenu
                title={item.title}
                hasBinding={hasBinding}
                canAppend={canAppend}
                canReset={modified}
                canDisable={canDisable}
                canRemove={isMulti}
                onAppend={handleAppend}
                onReset={handleMenuReset}
                onDisable={handleDisable}
                onRemove={handleRemovePrimary}
                onMenuOpen={handleMenuOpen}
                onWideCloseFocus={handleWideMenuCloseFocus}
              />
            ) : null}

            {/* Keep Enable/Add visible for unbound actions so rows cannot appear empty. */}
            {!clearOnly && !hasBinding && !showAppendSlot ? (
              <ShortcutUnboundAction
                title={item.title}
                canEnable={canEnable}
                addButtonRef={addShortcutButtonRef}
                onEnable={() => onEnableAction(item.id)}
                onAppend={handleAppend}
              />
            ) : null}

            {clearOnly ? (
              <span className="flex min-w-0 flex-col items-end gap-1 px-2">
                {effective.map((binding) => (
                  <ShortcutKeyCombo
                    key={binding}
                    keys={formatKeybinding(binding, platform)}
                    doubleTap={isDoubleTapBinding(binding)}
                    className="@max-[416px]/shortcut-row:flex-wrap @max-[416px]/shortcut-row:justify-end"
                  />
                ))}
              </span>
            ) : hasBinding ? (
              recorderFor(effective[0], 0)
            ) : null}
          </div>
        </div>

        {showTerminalException &&
        !clearOnly &&
        hasNonDoubleTapBinding &&
        TERMINAL_EXCEPTION_SCOPES.has(item.scope) &&
        isKeybindingPotentialTerminalConflict(item) ? (
          <label className="flex w-fit cursor-pointer items-center gap-1.5 ps-2 text-2xs leading-4 text-muted-foreground">
            <Checkbox
              size="sm"
              checked={terminalExceptionEnabled}
              onCheckedChange={(checked) => onToggleTerminalException?.(item.id, checked === true)}
              aria-label={t('settings.shortcuts.runInTerminalFor', 'Run {{value0}} in terminal', {
                value0: item.title
              })}
            />
            <span>{t('settings.shortcuts.runInTerminal', 'Run in terminal')}</span>
          </label>
        ) : null}

        <ShortcutRowMessage
          platform={platform}
          isRecording={isRecording}
          error={error}
          warnings={warnings}
        />
      </div>

      {isMulti
        ? effective.slice(1).map((binding, offset) => {
            const index = offset + 1
            return (
              <ShortcutBindingSubRow
                // Key by slot so editing a chord preserves recorder focus.
                key={index}
                actionId={item.id}
                title={item.title}
                platform={platform}
                isDigitIndex={isDigitIndex}
                binding={binding}
                bindingIndex={index}
                bindingCount={effective.length}
                recording={recordingBindingIndex === index}
                onStartRecording={onStartRecordingAt}
                onCancelRecording={onCancelRecording}
                onCapture={onCapture}
                onClearError={onClearError}
                onRemove={onRemoveBindingAt}
              />
            )
          })
        : null}

      {showAppendSlot ? (
        <ShortcutBindingSubRow
          key="append-slot"
          actionId={item.id}
          title={item.title}
          platform={platform}
          isDigitIndex={isDigitIndex}
          binding={null}
          bindingIndex={effective.length}
          bindingCount={effective.length + 1}
          recording
          isAppendSlot
          onStartRecording={onStartRecordingAt}
          onCancelRecording={onCancelRecording}
          onCapture={onCapture}
          onClearError={onClearError}
          onRemove={onRemoveBindingAt}
        />
      ) : null}
    </SearchableSetting>
  )
}
