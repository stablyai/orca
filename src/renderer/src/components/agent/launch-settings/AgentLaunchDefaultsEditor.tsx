import { useId, useLayoutEffect, useRef, useState } from 'react'
import { ResetWithUndoButton } from '../../reset-with-undo/ResetWithUndoButton'
import { Input } from '../../ui/input'
import { Textarea } from '../../ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import {
  parseAgentDefaultEnvDraft,
  stringifyAgentDefaultEnvDraft,
  type AgentDefaultEnvDraftInvalidReason
} from './agent-default-env-draft'
import { useAgentLaunchFieldWrite } from './use-agent-launch-field-write'
import { AgentArgsChoiceChips } from './AgentArgsChoiceChips'
import type { AgentArgsChoice } from './agent-args-choice'

export function AgentCommandOverrideInput({
  defaultCmd,
  cmdOverride,
  onSaveOverride
}: {
  defaultCmd: string
  cmdOverride: string | undefined
  onSaveOverride: (value: string) => void | Promise<void>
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
          onChange={(event) => setCmdDraft(event.target.value)}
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
            undoLabel={t('auto.components.settings.AgentsPane.2e45ca29b6', 'Command')}
            onReset={() => {
              const previous = cmdDraft.trim()
              write(
                '',
                () => onSaveOverride(''),
                () => setCmdDraft(defaultCmd)
              )
              // The saved override re-keys this input, which reseeds the draft.
              return previous && previous !== defaultCmd
                ? () => write(previous, () => onSaveOverride(previous))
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

export function AgentDefaultArgsInput({
  defaultArgs,
  argsOverride,
  onSaveArgs,
  choiceChips,
  note,
  disabled = false,
  onDraftChange,
  placeholder,
  onResetArgs,
  hideLabel = false,
  onDiscardArgs,
  containsFocus
}: {
  defaultArgs: string
  placeholder?: string
  onResetArgs?: () => void | Promise<void>
  containsFocus?: (target: EventTarget | null) => boolean
  onDiscardArgs?: () => void
  argsOverride: string
  onSaveArgs?: (value: string) => void | Promise<void>
  choiceChips?: readonly AgentArgsChoice[]
  note?: string
  disabled?: boolean
  onDraftChange?: (value: string) => void
  /** The caller already labels the field, e.g. with a disclosure row. */
  hideLabel?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState<string | null>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const chipRef = useRef<HTMLSpanElement>(null)
  const chipButtonRef = useRef<HTMLButtonElement>(null)
  const argsDraft = onDraftChange ? argsOverride : (draft ?? argsOverride)
  const { pending, write } = useAgentLaunchFieldWrite()
  const chipFlags = choiceChips?.map((chip) => chip.flag).join(' ')
  useLayoutEffect(() => {
    const input = inputRef.current
    const chip = chipRef.current
    if (!input) {
      return
    }
    input.style.textIndent = ''
    if (!chip) {
      return
    }
    const measure = (): void => {
      // Popover transforms change viewport geometry, but text-indent needs layout pixels.
      input.style.textIndent = `calc(${chip.offsetWidth}px + var(--spacing) * 2)`
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(chip)
    return () => observer.disconnect()
  }, [chipFlags])
  const commitArgs = (): void => {
    if (!onSaveArgs || disabled || pending || (!onDraftChange && draft === null)) {
      return
    }
    const value = argsDraft.trim()
    if (!onDraftChange && value === argsOverride) {
      setDraft(null)
      return
    }
    write(
      value,
      () => onSaveArgs(value),
      () => setDraft((current) => (current === draft ? null : current))
    )
  }

  return (
    <div className="flex min-w-0 flex-col gap-1">
      {hideLabel ? null : (
        <span className="text-xs text-muted-foreground">
          {t('auto.components.settings.AgentsPane.cfb3f35775', 'Arguments')}
        </span>
      )}
      <div className="flex min-w-0 items-center gap-2">
        <div
          className="scrollbar-sleek relative max-h-42 min-h-7 min-w-0 flex-1 overflow-x-hidden overflow-y-auto rounded-md border border-input px-3 py-0.75 shadow-xs transition-[color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 dark:bg-input/30"
          onBlur={(event) => {
            if (
              !(containsFocus
                ? containsFocus(event.relatedTarget)
                : event.currentTarget.contains(event.relatedTarget))
            ) {
              commitArgs()
            }
          }}
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              inputRef.current?.focus()
            }
          }}
        >
          {choiceChips?.length ? (
            <AgentArgsChoiceChips
              chips={choiceChips}
              chipRef={chipRef}
              buttonRef={chipButtonRef}
              disabled={disabled || pending}
              onRemove={(chip) => {
                if (disabled || pending) {
                  return
                }
                const next = chip.onRemove(argsDraft)
                if (!onDraftChange && draft !== null) {
                  setDraft(next)
                }
                inputRef.current?.focus()
              }}
            />
          ) : null}
          <Textarea
            variant="composite"
            ref={inputRef}
            rows={1}
            value={argsDraft}
            disabled={disabled}
            readOnly={pending}
            aria-label={t('auto.components.settings.AgentsPane.cfb3f35775', 'Arguments')}
            onChange={(event) =>
              (onDraftChange ?? setDraft)(event.target.value.replace(/[\r\n]/g, ''))
            }
            onKeyDown={(event) => {
              if (disabled || pending) {
                return
              }
              if (
                choiceChips?.length &&
                event.key === 'Backspace' &&
                !event.repeat &&
                !event.altKey &&
                !event.ctrlKey &&
                !event.metaKey &&
                event.currentTarget.selectionStart === 0 &&
                event.currentTarget.selectionEnd === 0
              ) {
                event.preventDefault()
                chipButtonRef.current?.focus()
              }
              if (event.key === 'Enter') {
                event.preventDefault()
                commitArgs()
                event.currentTarget.blur()
              }
              if (event.key === 'Escape') {
                setDraft(null)
                onDiscardArgs?.()
              }
            }}
            placeholder={
              choiceChips?.length
                ? undefined
                : placeholder ||
                  defaultArgs ||
                  t('auto.components.settings.AgentsPane.6f99bf5dd0', 'No default arguments')
            }
            spellCheck={false}
            className="block min-h-5 max-w-full [field-sizing:content] [overflow-wrap:anywhere]"
          />
        </div>
        {(argsOverride !== defaultArgs ||
          argsDraft !== defaultArgs ||
          Boolean(onResetArgs && choiceChips?.length)) && (
          <ResetWithUndoButton
            variant="ghost"
            size="xs"
            disabled={disabled}
            undoLabel={t('auto.components.settings.AgentsPane.cfb3f35775', 'Arguments')}
            onReset={() => {
              if (!onDraftChange) {
                setDraft(argsDraft)
              }
              write(
                defaultArgs,
                () => (onResetArgs ? onResetArgs() : onSaveArgs?.(defaultArgs)),
                () => setDraft((current) => (current === argsDraft ? null : current))
              )
              const previous = argsDraft.trim()
              // A custom onResetArgs may change more than the text, so only a plain save can be undone.
              return onResetArgs || !onSaveArgs || previous === defaultArgs
                ? undefined
                : () => write(previous, () => onSaveArgs(previous))
            }}
            className="h-7 shrink-0 text-xs text-muted-foreground hover:text-foreground"
          >
            {t('auto.components.settings.AgentsPane.5200dac9da', 'Reset')}
          </ResetWithUndoButton>
        )}
      </div>
      {note ? <p className="text-[11px] text-muted-foreground">{note}</p> : null}
    </div>
  )
}

export function AgentDefaultEnvInput({
  defaultEnv,
  envOverride,
  onSaveEnv
}: {
  defaultEnv: Record<string, string>
  envOverride: Record<string, string>
  onSaveEnv: (value: Record<string, string>) => void | Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const defaultEnvText = stringifyAgentDefaultEnvDraft(defaultEnv)
  const draftSeed = stringifyAgentDefaultEnvDraft(envOverride)
  const [draft, setDraft] = useState<string | null>(null)
  const envDraft = draft ?? draftSeed
  const { pending, write } = useAgentLaunchFieldWrite()
  const [envDraftError, setEnvDraftError] = useState<AgentDefaultEnvDraftInvalidReason | null>(null)
  const envDraftErrorId = useId()
  const commitEnv = (): void => {
    if (pending || draft === null) {
      return
    }
    if (envDraft === draftSeed) {
      setDraft(null)
      return
    }
    const parsedDraft = parseAgentDefaultEnvDraft(envDraft)
    setEnvDraftError(parsedDraft.invalidReason)
    if (!parsedDraft.invalidReason) {
      setDraft(envDraft)
      write(
        stringifyAgentDefaultEnvDraft(parsedDraft.env),
        () => onSaveEnv(parsedDraft.env),
        () => setDraft((current) => (current === envDraft ? null : current))
      )
    }
  }

  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-muted-foreground">
        {t('auto.components.settings.AgentsPane.8fbe1f37c1', 'Environment')}
      </span>
      <div className="flex items-center gap-2">
        <Input
          value={envDraft}
          readOnly={pending}
          onChange={(event) => {
            setDraft(event.target.value)
            if (envDraftError) {
              setEnvDraftError(null)
            }
          }}
          onBlur={commitEnv}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              commitEnv()
              event.currentTarget.blur()
            }
            if (event.key === 'Escape') {
              setDraft(null)
              setEnvDraftError(null)
            }
          }}
          placeholder={
            defaultEnvText ||
            t('auto.components.settings.AgentsPane.2d133152fa', 'No default environment')
          }
          spellCheck={false}
          aria-invalid={envDraftError ? true : undefined}
          aria-describedby={envDraftError ? envDraftErrorId : undefined}
          variant="code"
          className="h-7 flex-1"
        />
        {(draftSeed !== defaultEnvText || envDraft !== defaultEnvText) && (
          <ResetWithUndoButton
            variant="ghost"
            size="xs"
            undoLabel={t('auto.components.settings.AgentsPane.8fbe1f37c1', 'Environment')}
            onReset={() => {
              setDraft(envDraft)
              write(
                defaultEnvText,
                () => onSaveEnv(defaultEnv),
                () => {
                  setDraft((current) => (current === envDraft ? null : current))
                  setEnvDraftError(null)
                }
              )
              // An unparseable draft was never saved, so Undo returns to the saved environment.
              const parsed = parseAgentDefaultEnvDraft(envDraft)
              const previous = parsed.invalidReason ? envOverride : parsed.env
              const previousText = stringifyAgentDefaultEnvDraft(previous)
              return previousText === defaultEnvText
                ? undefined
                : () => write(previousText, () => onSaveEnv(previous))
            }}
            className="h-7 shrink-0 text-xs text-muted-foreground hover:text-foreground"
          >
            {t('auto.components.settings.AgentsPane.5200dac9da', 'Reset')}
          </ResetWithUndoButton>
        )}
      </div>
      {envDraftError && (
        <p id={envDraftErrorId} className="mt-1 text-[11px] text-destructive">
          {envDraftError === 'too-large'
            ? t(
                'auto.components.settings.AgentsPane.3f1bdf3cb4',
                'Environment text is too large to parse safely.'
              )
            : t(
                'settings.agents.environmentUnclosedQuote',
                'Close the quote to save the environment.'
              )}
        </p>
      )}
    </div>
  )
}
