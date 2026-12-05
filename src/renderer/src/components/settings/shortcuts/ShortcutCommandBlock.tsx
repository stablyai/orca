import React from 'react'
import { Ban, Plus, RotateCcw, Terminal } from 'lucide-react'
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
import { ResetWithUndoButton } from '../../reset-with-undo/ResetWithUndoButton'
import { shortcutResetUndoKey } from './shortcut-reset-undo-key'
import { ShortcutKeyCombo } from '../../ui/ShortcutKeyCombo'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import { TruncatedSidebarLabel } from '../../ui/truncated-sidebar-label'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { ShortcutBindingSubRow } from './ShortcutBindingSubRow'
import { ShortcutRecorderButton } from './ShortcutRecorderButton'
import { ShortcutRemoveButton } from './ShortcutRemoveButton'
import type { ShortcutTerminalStatus } from './shortcut-terminal-status'
import { useTranslate } from '@/i18n/use-translate'
import type { UndoReset } from '../../reset-with-undo/reset-undo-toast'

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
  onResetAction: (
    actionId: KeybindingActionId,
    button: HTMLButtonElement
  ) => Promise<UndoReset | undefined>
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
  const hasBinding = effective.length > 0
  const isMulti = !clearOnly && effective.length >= 2
  // An explicit empty override means the user turned the action off entirely.
  const isDisabled = modified && !hasBinding
  const isRecording = !clearOnly && recordingBindingIndex !== null
  const showAppendSlot = isRecording && recordingBindingIndex >= effective.length
  const isDigitIndex = isDigitIndexActionId(item.id)
  const canEnable = isDisabled && previousBindings.length > 0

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
      className="group/shortcut flex max-w-none flex-col"
    >
      <div className="-mx-2 flex min-h-9 items-center gap-3 rounded-md px-2 py-1 transition-colors hover:bg-accent/40 focus-within:bg-accent/40">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
          <TruncatedSidebarLabel
            text={item.title}
            className={cn('text-sm', isDisabled ? 'text-muted-foreground' : 'text-foreground')}
            tooltipSide="top"
            tooltipSideOffset={4}
          />
          {modified ? (
            <Badge variant="outline" className="shrink-0 text-[11px]">
              {t('auto.components.settings.ShortcutCommandBlock.287e07ddde', 'Modified')}
            </Badge>
          ) : null}
          {clearOnly ? (
            <span className="text-2xs text-muted-foreground">
              {t('settings.shortcuts.dashboardOff', 'Dashboard is off')}
            </span>
          ) : null}
          {isDisabled ? (
            <Badge variant="outline" className="shrink-0 text-[11px] text-muted-foreground">
              {t('auto.components.settings.ShortcutCommandBlock.3c83cd7d1c', 'Disabled')}
            </Badge>
          ) : null}
          {terminalStatus && hasBinding ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Badge
                  variant="outline"
                  className="shrink-0 gap-1 border-border/70 text-[11px] text-muted-foreground"
                >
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

        <div className="flex shrink-0 items-center gap-1">
          {/* Show Reset for every modified action, including disabled actions; reveal controls on hover/focus. */}
          <div
            className={cn(
              'flex items-center gap-0.5',
              !clearOnly &&
                'can-hover:opacity-0 transition-opacity group-hover/shortcut:opacity-100 group-focus-within/shortcut:opacity-100'
            )}
          >
            {!clearOnly && hasBinding && !showAppendSlot ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="text-muted-foreground hover:text-foreground"
                    aria-label={t(
                      'auto.components.settings.ShortcutCommandBlock.a0e2ef0e61',
                      'Add another shortcut for {{value0}}',
                      { value0: item.title }
                    )}
                    onClick={() => onAppendBinding(item.id)}
                  >
                    <Plus className="size-3" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={4}>
                  {t(
                    'auto.components.settings.ShortcutCommandBlock.245c83af24',
                    'Add another shortcut'
                  )}
                </TooltipContent>
              </Tooltip>
            ) : null}
            {modified ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <ResetWithUndoButton
                    variant="ghost"
                    size="icon-xs"
                    className="text-muted-foreground hover:text-foreground"
                    aria-label={t(
                      'auto.components.settings.ShortcutCommandBlock.07939d084e',
                      'Reset {{value0}} to default',
                      { value0: item.title }
                    )}
                    resetKey={shortcutResetUndoKey(item.id)}
                    undoLabel={item.title}
                    onReset={(event) => onResetAction(item.id, event.currentTarget)}
                  >
                    <RotateCcw className="size-3" />
                  </ResetWithUndoButton>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={4}>
                  {t(
                    'auto.components.settings.ShortcutCommandBlock.9b02917027',
                    'Reset to default'
                  )}
                </TooltipContent>
              </Tooltip>
            ) : null}
            {!clearOnly && hasBinding ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="text-muted-foreground hover:text-destructive"
                    aria-label={t(
                      'auto.components.settings.ShortcutCommandBlock.a799f90f82',
                      'Disable {{value0}}',
                      { value0: item.title }
                    )}
                    onClick={() => onDisableAction(item.id)}
                  >
                    <Ban className="size-3" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={4}>
                  {t(
                    'auto.components.settings.ShortcutCommandBlock.25e6e76618',
                    'Disable shortcut'
                  )}
                </TooltipContent>
              </Tooltip>
            ) : null}
            {isMulti ? (
              <ShortcutRemoveButton
                actionId={item.id}
                title={item.title}
                bindingIndex={0}
                onRemove={onRemoveBindingAt}
              />
            ) : null}
          </div>

          {/* Keep Enable/Add visible for unbound actions so rows cannot appear empty; Enable restores remembered chords. */}
          {!clearOnly && !hasBinding && !showAppendSlot ? (
            canEnable ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="text-muted-foreground hover:text-foreground"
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
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="text-muted-foreground hover:text-foreground"
                    aria-label={t(
                      'auto.components.settings.ShortcutCommandBlock.01481b964c',
                      'Add shortcut for {{value0}}',
                      { value0: item.title }
                    )}
                    onClick={() => onAppendBinding(item.id)}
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

          {clearOnly ? (
            <span className="flex flex-col items-end gap-1 px-2">
              {effective.map((binding) => (
                <ShortcutKeyCombo
                  key={binding}
                  keys={formatKeybinding(binding, platform)}
                  doubleTap={isDoubleTapBinding(binding)}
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
            'block whitespace-normal px-2 text-[11px] leading-4',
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
