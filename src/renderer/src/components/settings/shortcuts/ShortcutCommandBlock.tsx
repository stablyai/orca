import React, { useCallback, useEffect, useId, useRef } from 'react'
import { Plus, Terminal } from 'lucide-react'
import { isDigitIndexActionId } from '../../../../../shared/keybindings/definitions'
import { formatKeybinding } from '../../../../../shared/keybindings/formatting'
import { isDoubleTapBinding } from '../../../../../shared/keybindings/normalization'
import type {
  KeybindingActionId,
  KeybindingDefinition,
  KeybindingInput
} from '../../../../../shared/keybindings/types'
import { cn } from '../../../lib/class-names'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { ShortcutKeyCombo } from '../../ui/ShortcutKeyCombo'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import { TruncatedSidebarLabel } from '../../ui/truncated-sidebar-label'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { ShortcutBindingSubRow } from './ShortcutBindingSubRow'
import { ShortcutRecorderButton } from './ShortcutRecorderButton'
import { ShortcutRowActionButtons, ShortcutRowActionsMenu } from './ShortcutRowActionsMenu'
import type { ShortcutTerminalStatus } from './shortcut-terminal-status'
import { useTranslate } from '@/i18n/use-translate'

type ShortcutCommandBlockProps = {
  item: KeybindingDefinition
  groupTitle: string
  platform: NodeJS.Platform
  effective: readonly string[]
  modified: boolean
  clearOnly: boolean
  /** The desktop owns the key; the row only says where to change it. */
  managedByDesktop?: boolean
  error?: string
  warnings: readonly string[]
  terminalStatus?: ShortcutTerminalStatus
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
  managedByDesktop = false,
  error,
  warnings,
  terminalStatus,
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
  const editable = !clearOnly && !managedByDesktop
  const isMulti = editable && effective.length >= 2
  // An explicit empty override means the user turned the action off entirely.
  const isDisabled = modified && !hasBinding && !managedByDesktop
  const isRecording = !clearOnly && recordingBindingIndex !== null
  const showAppendSlot = isRecording && recordingBindingIndex >= effective.length
  const isDigitIndex = isDigitIndexActionId(item.id)
  const canEnable = isDisabled && previousBindings.length > 0
  const canAppend = editable && hasBinding && !showAppendSlot
  const canDisable = editable && hasBinding
  const hasWideActions = canAppend || modified || canDisable || isMulti
  const showNarrowMenu = editable && (hasBinding || !showAppendSlot) && hasWideActions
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

  const doubleTapHint = platform === 'darwin' ? '⇧⇧' : '⇧ ⇧'
  const recordingMessage = t(
    'auto.components.settings.ShortcutCommandBlock.eb72c52c28',
    'Press a shortcut, or double-tap a modifier (e.g. {{value0}}). Esc cancels.',
    { value0: doubleTapHint }
  )
  // A rejected chord keeps the recorder listening, so pair the error with a retry hint.
  const recordingHint = isRecording
    ? error
      ? t(
          'auto.components.settings.ShortcutCommandBlock.retryAfterError',
          'Press another shortcut, or Esc to cancel.'
        )
      : recordingMessage
    : ''
  const warningMessage = !error && !isRecording ? warnings.join(' ') : ''
  const helperTone = error || warningMessage ? 'error' : 'muted'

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
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
            <span
              className={cn(
                'min-w-0 @max-[416px]/shortcut-row:basis-full',
                isDisabled ? 'text-muted-foreground' : 'text-foreground'
              )}
            >
              <TruncatedSidebarLabel
                variant="shortcutTitle"
                text={item.title}
                checkVerticalTruncation
                tooltipSide="top"
                tooltipSideOffset={4}
              />
            </span>
            {modified && editable ? (
              <Badge variant="compactOutline">
                {t('auto.components.settings.ShortcutCommandBlock.287e07ddde', 'Modified')}
              </Badge>
            ) : null}
            {clearOnly ? (
              <span id={dashboardOffStatusId} className="text-2xs leading-4 text-muted-foreground">
                {dashboardOffLabel}
              </span>
            ) : null}
            {isDisabled ? (
              <Badge variant="compactMuted">
                {t('auto.components.settings.ShortcutCommandBlock.3c83cd7d1c', 'Disabled')}
              </Badge>
            ) : null}
            {terminalStatus && hasBinding ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Badge variant="compactSubtle">
                    <Terminal className="size-3" />
                    {terminalStatus.label}
                  </Badge>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={4}>
                  {terminalStatus.description}
                </TooltipContent>
              </Tooltip>
            ) : null}
          </div>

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
              modified={modified && !managedByDesktop}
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

            {/* Keep Enable/Add visible for unbound actions so rows cannot appear empty; Enable restores remembered chords. */}
            {editable && !hasBinding && !showAppendSlot ? (
              canEnable ? (
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="xs"
                  aria-label={t(
                    'auto.components.settings.ShortcutCommandBlock.482a60225d',
                    'Enable {{value0}}',
                    { value0: item.title }
                  )}
                  onClick={() => onEnableAction(item.id)}
                >
                  {t('auto.components.settings.ShortcutCommandBlock.6287677c37', 'Enable')}
                </Button>
              ) : (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      ref={addShortcutButtonRef}
                      type="button"
                      variant="ghost-muted"
                      size="icon-xs"
                      aria-label={t(
                        'auto.components.settings.ShortcutCommandBlock.01481b964c',
                        'Add shortcut for {{value0}}',
                        { value0: item.title }
                      )}
                      onClick={handleAppend}
                    >
                      <Plus className="size-3" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="top" sideOffset={4}>
                    {t('auto.components.settings.ShortcutCommandBlock.035a822ef0', 'Add shortcut')}
                  </TooltipContent>
                </Tooltip>
              )
            ) : null}

            {managedByDesktop ? (
              <span className="px-2 text-2xs leading-4 text-muted-foreground">
                {t('settings.shortcuts.managedByDesktop', 'Set in the desktop’s shortcut settings')}
              </span>
            ) : clearOnly ? (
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

        {error || recordingHint || warningMessage ? (
          <span
            className={cn(
              'block whitespace-normal text-2xs leading-4',
              helperTone === 'error' ? 'text-destructive' : 'text-muted-foreground'
            )}
            aria-live="polite"
          >
            {/* Separate nodes so ending recording keeps the error text (and a selection on it) mounted. */}
            {error ? <span>{error}</span> : null}
            {recordingHint ? (
              <span className={error ? 'ms-1' : undefined}>{recordingHint}</span>
            ) : null}
            {warningMessage}
          </span>
        ) : null}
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
