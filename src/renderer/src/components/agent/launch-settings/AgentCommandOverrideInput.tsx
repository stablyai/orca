import { useState } from 'react'
import { ResetWithUndoButton } from '../../reset-with-undo/ResetWithUndoButton'
import { dismissResetUndo } from '../../reset-with-undo/reset-undo-toast'
import { Input } from '../../ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { useAgentLaunchFieldWrite } from './use-agent-launch-field-write'

export function AgentCommandOverrideInput({
  defaultCmd,
  cmdOverride,
  onSaveOverride,
  resetKey
}: {
  defaultCmd: string
  cmdOverride: string | undefined
  onSaveOverride: (value: string) => void | Promise<void>
  /** Names the host and agent, so Undo survives a save re-keying (remounting) this input. */
  resetKey: string
}): React.JSX.Element {
  const t = useTranslate()
  const draftSeed = cmdOverride ?? defaultCmd
  const [cmdDraft, setCmdDraft] = useState(draftSeed)
  const { pending, write } = useAgentLaunchFieldWrite()
  const commitCmd = (): void => {
    const trimmed = cmdDraft.trim()
    if (!trimmed || trimmed === defaultCmd) {
      write(
        '',
        () => onSaveOverride(''),
        () => setCmdDraft(defaultCmd)
      )
    } else {
      write(trimmed, () => onSaveOverride(trimmed))
    }
  }

  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-muted-foreground">
        {t('auto.components.settings.AgentsPane.2e45ca29b6', 'Command')}
      </span>
      <div className="flex items-center gap-2">
        <Input
          value={cmdDraft}
          readOnly={pending}
          onChange={(event) => {
            dismissResetUndo(resetKey)
            setCmdDraft(event.target.value)
          }}
          onBlur={commitCmd}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              commitCmd()
              event.currentTarget.blur()
            }
            if (event.key === 'Escape') {
              setCmdDraft(draftSeed)
              event.currentTarget.blur()
            }
          }}
          placeholder={defaultCmd}
          spellCheck={false}
          variant="code"
          className="h-7 flex-1"
        />
        {cmdOverride && (
          <ResetWithUndoButton
            variant="ghost"
            size="xs"
            resetKey={resetKey}
            undoLabel={t('auto.components.settings.AgentsPane.2e45ca29b6', 'Command')}
            onReset={async () => {
              const previous = cmdDraft.trim()
              const reset = write(
                '',
                () => onSaveOverride(''),
                () => setCmdDraft(defaultCmd)
              )
              // The saved override re-keys this input, which reseeds the draft.
              // Agent saves report their own failures, so Undo returns no result.
              return (await reset) && previous && previous !== defaultCmd
                ? () => void write(previous, () => onSaveOverride(previous))
                : undefined
            }}
            className="h-7 shrink-0 text-xs text-muted-foreground hover:text-foreground"
          >
            {t('auto.components.settings.AgentsPane.5200dac9da', 'Reset')}
          </ResetWithUndoButton>
        )}
      </div>
    </div>
  )
}
