import { useId, useState } from 'react'
import { flushSync } from 'react-dom'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { useResetUndo } from '@/components/settings/form-controls/reset-undo'
import {
  useAgentLaunchFieldWrite,
  useSaveLaunchFieldBeforeWindowClose
} from './use-agent-launch-field-write'

export function AgentCommandOverrideInput({
  defaultCmd,
  cmdOverride,
  onSaveOverride,
  undoField,
  disabled = false,
  note
}: {
  defaultCmd: string
  cmdOverride: string | undefined
  /** Called only when the saved command changes. */
  onSaveOverride: (value: string) => void | Promise<void>
  undoField: string
  disabled?: boolean
  note?: string
}): React.JSX.Element {
  const t = useTranslate()
  const draftSeed = cmdOverride ?? defaultCmd
  const [cmdDraft, setCmdDraft] = useState(draftSeed)
  const { pending, settled, write } = useAgentLaunchFieldWrite()
  const noteId = useId()
  const commandLabel = t('auto.components.settings.AgentsPane.2e45ca29b6', 'Command')
  const offerUndo = useResetUndo({
    field: undoField,
    label: commandLabel,
    atDefault: cmdDraft === defaultCmd
  })
  const resetCmd = (onReset?: () => void): void =>
    write(
      '',
      () => onSaveOverride(''),
      () => {
        setCmdDraft(defaultCmd)
        onReset?.()
      }
    )
  const commitCmd = (): void => {
    if (disabled || pending) {
      return
    }
    const trimmed = cmdDraft.trim()
    const next = trimmed === defaultCmd ? '' : trimmed
    // An untouched field keeps a saved command that equals the default or has outer spaces.
    if (cmdDraft === draftSeed || trimmed === draftSeed || next === (cmdOverride ?? '')) {
      setCmdDraft(draftSeed)
    } else if (next) {
      write(next, () => onSaveOverride(next))
    } else {
      resetCmd()
    }
  }
  useSaveLaunchFieldBeforeWindowClose(cmdDraft, commitCmd, settled)

  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-muted-foreground">{commandLabel}</span>
      <div className="flex items-center gap-2">
        <Input
          aria-label={commandLabel}
          value={cmdDraft}
          disabled={disabled}
          readOnly={pending}
          onChange={(event) => setCmdDraft(event.target.value)}
          onBlur={commitCmd}
          onKeyDown={(event) => {
            if (disabled || pending) {
              return
            }
            if (event.key === 'Enter') {
              commitCmd()
              event.currentTarget.blur()
            }
            if (event.key === 'Escape') {
              event.preventDefault()
              // Why: blur() runs onBlur at once; without the flush it saves the edit.
              flushSync(() => setCmdDraft(draftSeed))
              event.currentTarget.blur()
            }
          }}
          placeholder={defaultCmd}
          spellCheck={false}
          aria-describedby={note ? noteId : undefined}
          variant="code"
          className="h-7 flex-1"
        />
        {cmdOverride && !disabled && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => {
              const previous = cmdDraft.trim()
              resetCmd(() => offerUndo(() => write(previous, () => onSaveOverride(previous))))
            }}
            className="h-7 shrink-0 text-xs text-muted-foreground hover:text-foreground"
          >
            {t('auto.components.settings.AgentsPane.5200dac9da', 'Reset')}
          </Button>
        )}
      </div>
      {note ? (
        <p id={noteId} className="text-2xs text-muted-foreground">
          {note}
        </p>
      ) : null}
    </div>
  )
}
