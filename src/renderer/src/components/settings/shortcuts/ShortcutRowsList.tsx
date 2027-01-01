import React from 'react'
import type {
  KeybindingActionId,
  KeybindingInput,
  TerminalShortcutPolicy
} from '#shared/keybindings/types'
import { cn } from '../../../lib/class-names'
import { ShortcutCommandBlock } from './ShortcutCommandBlock'
import type { ShortcutRowsByGroup } from './ShortcutFilterRail'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { translateShortcutGroupTitle } from './shortcut-action-copy'

const EMPTY_BINDINGS: readonly string[] = []

export function ShortcutRowsList({
  className,
  groups,
  platform,
  terminalShortcutPolicy,
  terminalFirstShortcutExceptions,
  onToggleTerminalException,
  errors,
  disableMemory,
  recordingActionId,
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
}: {
  className?: string
  groups: ShortcutRowsByGroup[]
  platform: NodeJS.Platform
  terminalShortcutPolicy: TerminalShortcutPolicy
  terminalFirstShortcutExceptions: readonly KeybindingActionId[]
  onToggleTerminalException: (actionId: KeybindingActionId, enabled: boolean) => void
  errors: Partial<Record<KeybindingActionId, string>>
  disableMemory: Partial<Record<KeybindingActionId, string[]>>
  recordingActionId: KeybindingActionId | null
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
}): React.JSX.Element {
  const t = useTranslate()
  if (groups.length === 0) {
    return (
      <div
        className={cn(
          'rounded-md border border-dashed border-border/70 px-4 py-8 text-center text-sm text-muted-foreground',
          className
        )}
      >
        {t(
          'auto.components.settings.ShortcutRowsList.4ce3cd24d9',
          'No shortcuts match those filters.'
        )}
      </div>
    )
  }

  return (
    <div className={cn('flex flex-col gap-10', className)}>
      {groups.map((group) => (
        <SettingsGroup key={group.title} title={translateShortcutGroupTitle(group.title)}>
          {group.rows.map((row) => (
            <ShortcutCommandBlock
              key={row.item.id}
              item={row.item}
              groupTitle={group.title}
              platform={platform}
              effective={row.effective}
              modified={row.modified}
              clearOnly={row.clearOnly}
              error={errors[row.item.id]}
              warnings={row.warnings}
              terminalStatus={row.terminalStatus}
              showTerminalException={terminalShortcutPolicy === 'terminal-first'}
              terminalExceptionEnabled={terminalFirstShortcutExceptions.includes(row.item.id)}
              onToggleTerminalException={onToggleTerminalException}
              previousBindings={disableMemory[row.item.id] ?? EMPTY_BINDINGS}
              recordingBindingIndex={
                recordingActionId === row.item.id ? recordingBindingIndex : null
              }
              onStartRecordingAt={onStartRecordingAt}
              onAppendBinding={onAppendBinding}
              onCancelRecording={onCancelRecording}
              onCapture={onCapture}
              onClearError={onClearError}
              onRemoveBindingAt={onRemoveBindingAt}
              onResetAction={onResetAction}
              onDisableAction={onDisableAction}
              onEnableAction={onEnableAction}
            />
          ))}
        </SettingsGroup>
      ))}
    </div>
  )
}
