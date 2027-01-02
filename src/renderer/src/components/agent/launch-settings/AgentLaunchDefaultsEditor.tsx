import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Textarea } from '../../ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import { useSaveBeforeWindowClose } from '@/app-shell/shutdown/use-save-before-window-close'
import { useResetUndo } from '@/components/settings/form-controls/reset-undo'
import {
  parseAgentDefaultEnvDraft,
  stringifyAgentDefaultEnvDraft,
  type AgentDefaultEnvDraftInvalidReason
} from './agent-default-env-draft'
import {
  useAgentLaunchFieldWrite,
  useSaveLaunchFieldBeforeWindowClose
} from './use-agent-launch-field-write'
import { AgentArgsChoiceChips } from './AgentArgsChoiceChips'
import type { AgentArgsChoice } from './agent-args-choice'
import { joinArgumentLines } from '@/lib/text-input/arguments-line-breaks'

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
  undoField,
  hideLabel = false,
  onDiscardArgs,
  containsFocus,
  savesBeforeWindowClose = false
}: {
  defaultArgs: string
  placeholder?: string
  /** Replaces the plain reset, including its Undo. */
  onResetArgs?: () => void
  /** Offers Undo after a reset; absent where the caller has none. */
  undoField?: string
  containsFocus?: (target: EventTarget | null) => boolean
  onDiscardArgs?: () => void
  argsOverride: string
  onSaveArgs?: (value: string, reason?: 'blur' | 'enter') => void | Promise<void>
  choiceChips?: readonly AgentArgsChoice[]
  note?: string
  disabled?: boolean
  onDraftChange?: (value: string) => void
  /** The caller already labels the field, e.g. with a disclosure row. */
  hideLabel?: boolean
  /** Set only where `onSaveArgs` stores the value itself, not in a parent draft. */
  savesBeforeWindowClose?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState<string | null>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const chipRef = useRef<HTMLSpanElement>(null)
  const chipButtonRef = useRef<HTMLButtonElement>(null)
  const argsDraft = onDraftChange ? argsOverride : (draft ?? argsOverride)
  const { pending, settled, write } = useAgentLaunchFieldWrite()
  const argumentsLabel = t('auto.components.settings.AgentsPane.cfb3f35775', 'Arguments')
  const offerUndo = useResetUndo({
    field: undoField,
    label: argumentsLabel,
    atDefault: argsDraft === defaultArgs
  })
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
  const commitArgs = (reason: 'blur' | 'enter'): void => {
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
      () => onSaveArgs(value, reason),
      () => setDraft((current) => (current === draft ? null : current))
    )
  }
  useSaveLaunchFieldBeforeWindowClose(
    argsDraft,
    () => {
      if (savesBeforeWindowClose) {
        commitArgs('blur')
      }
    },
    settled
  )

  return (
    <div className="flex min-w-0 flex-col gap-1">
      {hideLabel ? null : <span className="text-xs text-muted-foreground">{argumentsLabel}</span>}
      <div className="flex min-w-0 items-center gap-2">
        <div
          className="scrollbar-sleek relative max-h-42 min-h-7 min-w-0 flex-1 overflow-x-hidden overflow-y-auto rounded-md border border-input px-3 py-0.75 shadow-xs transition-[color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 dark:bg-input/30"
          onBlur={(event) => {
            if (
              !(containsFocus
                ? containsFocus(event.relatedTarget)
                : event.currentTarget.contains(event.relatedTarget))
            ) {
              commitArgs('blur')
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
            dir="ltr"
            ref={inputRef}
            rows={1}
            value={argsDraft}
            disabled={disabled}
            readOnly={pending}
            aria-label={argumentsLabel}
            onChange={(event) => (onDraftChange ?? setDraft)(joinArgumentLines(event.target.value))}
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
                commitArgs('enter')
                event.currentTarget.blur()
              }
              if (event.key === 'Escape') {
                if (argsDraft !== argsOverride || onDiscardArgs) {
                  // Settings closes on an Escape nothing has handled.
                  event.preventDefault()
                }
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
        {(argsOverride !== defaultArgs || argsDraft !== defaultArgs) && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={disabled}
            onClick={() => {
              if (onResetArgs) {
                onResetArgs()
                return
              }
              if (!onDraftChange) {
                setDraft(argsDraft)
              }
              write(
                defaultArgs,
                () => onSaveArgs?.(defaultArgs),
                () => {
                  setDraft((current) => (current === argsDraft ? null : current))
                  const previous = argsDraft.trim()
                  if (undoField && previous !== defaultArgs) {
                    offerUndo(() => write(previous, () => onSaveArgs?.(previous)))
                  }
                }
              )
            }}
            className="h-7 shrink-0 text-xs text-muted-foreground hover:text-foreground"
          >
            {t('auto.components.settings.AgentsPane.5200dac9da', 'Reset')}
          </Button>
        )}
      </div>
      {note ? <p className="text-[11px] text-muted-foreground">{note}</p> : null}
    </div>
  )
}

export function AgentDefaultEnvInput({
  defaultEnv,
  envOverride,
  onSaveEnv,
  undoField
}: {
  defaultEnv: Record<string, string>
  envOverride: Record<string, string>
  onSaveEnv: (value: Record<string, string>) => void | Promise<void>
  undoField: string
}): React.JSX.Element {
  const t = useTranslate()
  const defaultEnvText = stringifyAgentDefaultEnvDraft(defaultEnv)
  const draftSeed = stringifyAgentDefaultEnvDraft(envOverride)
  const [draft, setDraft] = useState<string | null>(null)
  const envDraft = draft ?? draftSeed
  const { pending, settled, write } = useAgentLaunchFieldWrite()
  const [envDraftError, setEnvDraftError] = useState<AgentDefaultEnvDraftInvalidReason | null>(null)
  const envDraftErrorId = useId()
  const hasEnvDraftErrorText = envDraftError !== null && envDraftError !== 'stray-word'
  const inputRef = useRef<HTMLInputElement>(null)
  const invalidDraftStoppedClose = useRef(false)
  /** False when the draft cannot be read, so it was not saved. */
  const commitEnv = (): boolean => {
    if (pending || draft === null) {
      return true
    }
    if (envDraft === draftSeed) {
      setDraft(null)
      return true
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
    return !parsedDraft.invalidReason
  }

  useSaveBeforeWindowClose(envDraft, async (automatic) => {
    const readable = commitEnv()
    await settled()
    // Unreadable text stops only one close, so it can be corrected without trapping a quit.
    if (readable || automatic || invalidDraftStoppedClose.current) {
      return true
    }
    invalidDraftStoppedClose.current = true
    inputRef.current?.focus()
    return 'stay'
  })

  const environmentLabel = t('auto.components.settings.AgentsPane.8fbe1f37c1', 'Environment')
  const offerUndo = useResetUndo({
    field: undoField,
    label: environmentLabel,
    atDefault: envDraft === defaultEnvText
  })

  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-muted-foreground">{environmentLabel}</span>
      <div className="flex items-center gap-2">
        <Input
          ref={inputRef}
          aria-label={environmentLabel}
          value={envDraft}
          readOnly={pending}
          onChange={(event) => {
            invalidDraftStoppedClose.current = false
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
              if (envDraft !== draftSeed) {
                event.preventDefault()
              }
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
          aria-describedby={hasEnvDraftErrorText ? envDraftErrorId : undefined}
          variant="code"
          className="h-7 flex-1"
        />
        {(draftSeed !== defaultEnvText || envDraft !== defaultEnvText) && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => {
              setDraft(envDraft)
              write(
                defaultEnvText,
                () => onSaveEnv(defaultEnv),
                () => {
                  setDraft((current) => (current === envDraft ? null : current))
                  setEnvDraftError(null)
                  // Text that never parsed was never saved, so Undo goes back to the saved environment.
                  const parsed = parseAgentDefaultEnvDraft(envDraft)
                  const previous = parsed.invalidReason ? envOverride : parsed.env
                  const previousText = stringifyAgentDefaultEnvDraft(previous)
                  if (previousText !== defaultEnvText) {
                    offerUndo(() => write(previousText, () => onSaveEnv(previous)))
                  }
                }
              )
            }}
            className="h-7 shrink-0 text-xs text-muted-foreground hover:text-foreground"
          >
            {t('auto.components.settings.AgentsPane.5200dac9da', 'Reset')}
          </Button>
        )}
      </div>
      {hasEnvDraftErrorText && (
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
