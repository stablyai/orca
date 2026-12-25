import { useId, type RefObject } from 'react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { WorkspaceEmojiPickerButton } from '@/components/workspace-emoji/WorkspaceEmojiPickerButton'
import { WorkspaceEmojiSuggestionPopover } from '@/components/workspace-emoji/WorkspaceEmojiSuggestionPopover'
import { useWorkspaceEmojiShortcodeInput } from '@/components/workspace-emoji/useWorkspaceEmojiShortcodeInput'
import type { PendingWorkspaceEmojiShortcodes } from '@/lib/workspace/display/pending-workspace-emoji-shortcodes'
import { useTranslate } from '@/i18n/use-translate'

type WorktreeDisplayNameFieldProps = {
  disabled: boolean
  inputRef: RefObject<HTMLInputElement | null>
  onEnter: () => void | Promise<void>
  onValueChange: (value: string) => void
  pendingShortcodes: PendingWorkspaceEmojiShortcodes
  portalContainer: HTMLElement | null
  readOnly: boolean
  value: string
}

export function WorktreeDisplayNameField({
  disabled,
  inputRef,
  onEnter,
  onValueChange,
  pendingShortcodes,
  portalContainer,
  readOnly,
  value
}: WorktreeDisplayNameFieldProps): React.JSX.Element {
  const t = useTranslate()
  const inputId = useId()
  const emojiInput = useWorkspaceEmojiShortcodeInput({
    disabled,
    inputRef,
    onValueChange,
    pendingShortcodes,
    value
  })

  return (
    <div className="space-y-1">
      <Label htmlFor={inputId} className="text-[11px] font-medium text-muted-foreground">
        {t('auto.components.sidebar.WorktreeMetaDialog.ad5e4e514f', 'Display Name')}
      </Label>
      <div className="relative">
        <Input
          id={inputId}
          ref={inputRef}
          value={value}
          readOnly={readOnly}
          onChange={(event) =>
            emojiInput.handleValueChange(event.target.value, event.target.selectionStart)
          }
          onSelect={(event) => emojiInput.syncCursor(event.currentTarget)}
          onKeyDown={(event) => {
            if (emojiInput.handleKeyDown(event) || event.key !== 'Enter') {
              return
            }
            event.preventDefault()
            void onEnter()
          }}
          placeholder={t(
            'auto.components.sidebar.WorktreeMetaDialog.7f21e0464f',
            'Custom display name...'
          )}
          adornment="trailing"
          className="h-8 text-xs"
        />
        <WorkspaceEmojiPickerButton
          className="absolute top-1/2 right-1 -translate-y-1/2"
          disabled={disabled}
          inputRef={inputRef}
          onValueChange={(nextValue) => {
            pendingShortcodes.edit(nextValue)
            onValueChange(nextValue)
          }}
        />
      </div>
      <WorkspaceEmojiSuggestionPopover
        anchorRef={inputRef}
        open={emojiInput.open}
        commandValue={emojiInput.commandValue}
        heading={t('auto.components.new.workspace.SmartWorkspaceNameField.emoji', 'Emoji')}
        suggestions={emojiInput.suggestions}
        onCommandValueChange={emojiInput.onCommandValueChange}
        onSelect={emojiInput.selectSuggestion}
        onOpenChange={(open) => !open && emojiInput.close()}
        portalContainer={portalContainer}
        side="bottom"
      />
      <p className="text-xs text-muted-foreground">
        {t('workspace.links.nameHelp', 'Shown in the sidebar. The folder name stays the same.')}
      </p>
    </div>
  )
}
