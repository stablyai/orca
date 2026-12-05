import { useId, useState } from 'react'
import { BUILT_IN_DICTATION_CLEANUP_INSTRUCTIONS } from '../../../../../shared/speech/dictation/dictation-cleanup'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import { ResetWithUndoButton } from '../../reset-with-undo/ResetWithUndoButton'
import { dismissResetUndo } from '../../reset-with-undo/reset-undo-toast'
import { Label } from '../../ui/label'
import { Textarea } from '../../ui/textarea'
import { SettingsRow } from '../form-controls/SettingsFormControls'

const VOICE_INSTRUCTIONS_RESET_KEY = 'voice-cleanup-instructions'

/** Collapsed to a summary; Edit opens the built-in or saved text to change in place. */
export function VoiceCleanupInstructionsSetting({
  instructions,
  onSave
}: {
  /** Absent: the built-in instructions. */
  instructions: string | undefined
  onSave: (instructions: string | undefined) => void
}): React.JSX.Element {
  const t = useTranslate()
  const fieldId = useId()
  const [draft, setDraft] = useState<string | null>(null)
  const custom = instructions?.trim() ? instructions : undefined
  const label = t('components.settings.voice.cleanup.instructions.label', 'Instructions')
  if (draft === null) {
    return (
      <SettingsRow
        label={label}
        description={
          custom
            ? t('components.settings.voice.cleanup.instructions.custom', 'Your own instructions.')
            : t(
                'components.settings.voice.cleanup.instructions.builtIn',
                'Built-in: fix punctuation, numbers and corrections. Keep my wording.'
              )
        }
        control={
          <Button
            variant="outline"
            size="sm"
            onClick={() => setDraft(custom ?? BUILT_IN_DICTATION_CLEANUP_INSTRUCTIONS)}
          >
            {t('components.settings.voice.cleanup.instructions.edit', 'Edit')}
          </Button>
        }
      />
    )
  }
  // Undo restores into this editor session only, so closing it retires the Undo.
  const close = (): void => {
    dismissResetUndo(VOICE_INSTRUCTIONS_RESET_KEY)
    setDraft(null)
  }
  const save = (): void => {
    const text = draft.trim()
    onSave(text && text !== BUILT_IN_DICTATION_CLEANUP_INSTRUCTIONS ? text : undefined)
    close()
  }
  return (
    <div data-settings-row="" className="space-y-2 py-3">
      <div className="space-y-1">
        <Label htmlFor={fieldId}>{label}</Label>
        <p className="text-xs text-muted-foreground">
          {t(
            'components.settings.voice.cleanup.instructions.emptyHint',
            'Leave empty for the built-in ones.'
          )}
        </p>
      </div>
      <Textarea
        id={fieldId}
        value={draft}
        rows={4}
        onChange={(event) => {
          dismissResetUndo(VOICE_INSTRUCTIONS_RESET_KEY)
          setDraft(event.target.value)
        }}
      />
      <div className="flex justify-end gap-2">
        <ResetWithUndoButton
          variant="ghost"
          size="sm"
          resetKey={VOICE_INSTRUCTIONS_RESET_KEY}
          undoLabel={label}
          onReset={() => {
            const previous = draft
            setDraft(BUILT_IN_DICTATION_CLEANUP_INSTRUCTIONS)
            // Only an unedited, still-open draft holds the reset text.
            return () =>
              setDraft((current) =>
                current === BUILT_IN_DICTATION_CLEANUP_INSTRUCTIONS ? previous : current
              )
          }}
        >
          {t('components.settings.voice.cleanup.instructions.reset', 'Reset')}
        </ResetWithUndoButton>
        <Button variant="outline" size="sm" onClick={close}>
          {t('components.settings.voice.cleanup.instructions.cancel', 'Cancel')}
        </Button>
        <Button size="sm" onClick={save}>
          {t('components.settings.voice.cleanup.instructions.save', 'Save')}
        </Button>
      </div>
    </div>
  )
}
