import { useTranslate } from '@/i18n/use-translate'
import React, { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import type { BotToolContext, BotToolDetails, BotToolInput, BotToolServer } from '#shared/bot-tools'
import { parseBotToolPaste } from '#shared/bot-tool-paste'
import { botToolErrorMessage } from './bot-tools-client'
import {
  botToolDraftError,
  botToolDraftInput,
  draftFromServer,
  emptyBotToolDraft,
  type BotToolDraft
} from '#shared/bots/tools/bot-tool-draft'
import { BotToolDetailsFields } from './BotToolDetailsFields'
import { BotToolEditorFooter } from './BotToolEditorFooter'
import { BotToolExecutionContext } from './BotToolExecutionContext'
import { BotToolNameCollision } from './BotToolNameCollision'
import { BotToolPasteDecision } from './BotToolPasteDecision'
import { BotToolPastedServers } from './BotToolPastedServers'
import { BotToolSourceField } from './BotToolSourceField'

/** The editor outside a bot (Settings › MCP servers): its own words, and no bot facts. */
type BotToolEditorWords = {
  sourceLabel: string
  sourceHint: string
  nameTaken: (name: string) => string
}

const addressChanged = (from: BotToolDraft, to: BotToolDraft): boolean =>
  from.mode !== to.mode ||
  from.url !== to.url ||
  from.command !== to.command ||
  from.args !== to.args

function useToolSaving(onSavingChange?: (saving: boolean) => void) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const save = (saving: Promise<void>): void => {
    setBusy(true)
    onSavingChange?.(true)
    setError(null)
    void saving
      .catch((caught: unknown) => setError(botToolErrorMessage(caught)))
      .finally(() => {
        setBusy(false)
        onSavingChange?.(false)
      })
  }
  return { busy, error, setError, save }
}

function CommandWarning({ host }: { host: string | null }): React.JSX.Element {
  const t = useTranslate()
  return (
    <p className="text-xs text-muted-foreground">
      {host
        ? t(
            'settings.bots.tools.details.commandWarningOnHost',
            'The command runs in this bot’s home folder on {{host}}. Orca may also run it to test the tool when you add or save it. Only add software you trust.',
            { host }
          )
        : t(
            'settings.bots.tools.details.commandWarning',
            'The command runs in this bot’s home folder on this computer. Orca may also run it to test the tool when you add or save it. Only add software you trust.'
          )}
    </p>
  )
}

export function BotToolEditor({
  heading,
  context,
  host,
  saved,
  taken,
  onSave,
  onCancel,
  onSavingChange,
  onUnsavedChange,
  words,
  parsePaste,
  onSaveMany,
  initial
}: {
  heading?: React.ReactNode
  context: BotToolContext | Pick<BotToolContext, 'platform'>
  /** The bot's computer when it is a paired server; null for this one. */
  host: string | null
  saved?: BotToolDetails
  taken: ReadonlySet<string>
  onSave: (input: BotToolInput) => Promise<void>
  onCancel: () => void
  onSavingChange?: (saving: boolean) => void
  /** Whether closing now loses something entered here. */
  onUnsavedChange?: (unsaved: boolean) => void
  words?: BotToolEditorWords
  /** The servers a paste names; one by default. */
  parsePaste?: (text: string) => BotToolServer[]
  /** Adds the servers left checked from a paste that named several. */
  onSaveMany?: (inputs: BotToolInput[]) => Promise<void>
  /** A new server's details to start from, e.g. a catalog app that needs a token header. */
  initial?: BotToolServer
}): React.JSX.Element {
  const t = useTranslate()
  const [start] = useState(() =>
    saved ? draftFromServer(saved.server) : initial ? draftFromServer(initial) : emptyBotToolDraft()
  )
  const [draft, setDraft] = useState(start)
  const [source, setSource] = useState('')
  const [readText, setReadText] = useState('')
  const [manual, setManual] = useState(Boolean(saved ?? initial))
  const [touched, setTouched] = useState(false)
  const [pending, setPending] = useState(false)
  const [expanded, setExpanded] = useState(Boolean(saved ?? initial))
  const { busy, error, setError, save } = useToolSaving(onSavingChange)
  const [pasteError, setPasteError] = useState<string | null>(null)
  // A paste naming several servers, and the names left checked.
  const [found, setFound] = useState<BotToolServer[] | null>(null)
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set())
  const detailsRef = useRef<HTMLDivElement>(null)

  // Prefilled catalog entries (e.g. GitHub token header) focus the empty secret input instead of the paste box.
  useEffect(() => {
    if (!initial || saved) {
      return
    }
    const emptySecret = detailsRef.current?.querySelector<HTMLInputElement>(
      'input[data-secret-value][value=""]'
    )
    emptySecret?.focus()
  }, [initial, saved])

  const unsaved = source.trim() !== '' || JSON.stringify(draft) !== JSON.stringify(start)
  useEffect(() => {
    onUnsavedChange?.(unsaved)
    return () => onUnsavedChange?.(false)
  }, [unsaved, onUnsavedChange])

  // A name already taken (before, or by an earlier try of this paste) is never added again.
  const picked =
    found?.filter((server) => checked.has(server.name) && !taken.has(server.name)) ?? []
  // What was read before is not what typed text adds.
  const unread = source !== readText
  const many = !unread && found !== null && onSaveMany !== undefined
  const collision = !unread && !many && taken.has(draft.name)
  const invalid = many
    ? picked.length === 0
      ? t('settings.mcpServers.custom.noneChecked', 'Check a server to add.')
      : null
    : botToolDraftError(draft, context.platform, t, saved)
  const hasDraftContent = Boolean(
    draft.name || draft.url || draft.command || draft.headers.length > 0 || draft.env.length > 0
  )
  // Don't show a red alert on a fresh prefilled catalog form before the user types or clicks Add,
  // but do show validation errors right away after a paste or manual edit.
  const showInvalid = Boolean(invalid) && (touched || (!initial && hasDraftContent))

  const isHomePath = (value: string): boolean =>
    value.startsWith('~/') || (context.platform === 'win32' && value.startsWith('~\\'))
  const showHomePathHint =
    !unread &&
    !pending &&
    (many
      ? picked.some(
          (server) =>
            'command' in server &&
            (server.args.some(isHomePath) || Object.values(server.env ?? {}).some(isHomePath))
        )
      : draft.mode === 'command' &&
        (draft.args.some((arg) => isHomePath(arg.value)) ||
          draft.env.some((row) => isHomePath(row.value))))

  const warnsAboutCommand = (next: BotToolDraft): boolean => next.mode === 'command' && !words
  const commandWarned = warnsAboutCommand(draft)

  /** The one server the text names; null when it names several or can't be read. */
  const apply = (text: string): BotToolDraft | null => {
    setReadText(text)
    setPending(false)
    setManual(false)
    setError(null)
    setPasteError(null)
    setFound(null)
    try {
      const servers = parsePaste ? parsePaste(text) : [parseBotToolPaste(text, context.platform, t)]
      if (servers.length > 1) {
        setFound(servers)
        setChecked(new Set(servers.map((server) => server.name)))
        setDraft(emptyBotToolDraft())
        return null
      }
      const nextDraft = servers[0] ? draftFromServer(servers[0]) : emptyBotToolDraft()
      setDraft(nextDraft)
      if (servers[0] && botToolDraftError(nextDraft, context.platform, t, saved)) {
        setExpanded(true)
        setTouched(true)
      }
      return nextDraft
    } catch (caught) {
      setDraft(emptyBotToolDraft())
      setPasteError(
        caught instanceof Error
          ? caught.message
          : t('bots.tools.pasteInvalid', 'The paste is invalid.')
      )
      return null
    }
  }
  const readSource = (text: string): BotToolDraft | null => {
    if (manual) {
      setReadText(text)
      setPending(true)
      setPasteError(null)
      return null
    }
    return apply(text)
  }
  /** The click or key then edits the details just read. */
  const readBeforeEdit = (): void => {
    if (unread) {
      flushSync(() => readSource(source))
    }
  }
  const clearSource = (): void => {
    setPending(false)
    setSource('')
    setReadText('')
  }
  const canSubmitUntouchedInitial = Boolean(initial) && !touched && !many
  const canSubmit =
    !busy &&
    !pending &&
    (unread || (!pasteError && !collision && (!invalid || canSubmitUntouchedInitial)))
  return (
    <form
      className={cn('flex min-h-0 min-w-0 flex-col gap-4', heading && 'flex-1')}
      onSubmit={(event) => {
        event.preventDefault()
        if (!canSubmit) {
          return
        }
        if (unread) {
          const next = readSource(source)
          // A command is saved by the next submit, once its warning shows.
          if (
            next &&
            (commandWarned || !warnsAboutCommand(next)) &&
            !taken.has(next.name) &&
            !botToolDraftError(next, context.platform, t, saved)
          ) {
            save(onSave(botToolDraftInput(next)))
          }
          return
        }
        if (invalid) {
          setTouched(true)
          return
        }
        save(
          many && found
            ? onSaveMany(picked.map((server) => botToolDraftInput(draftFromServer(server))))
            : onSave(botToolDraftInput(draft))
        )
      }}
    >
      <div
        className={cn(
          'scrollbar-sleek -mx-3 min-h-0 overflow-y-auto px-3 pb-1 wrap-anywhere',
          heading && 'flex-1'
        )}
      >
        {heading}
        <fieldset disabled={busy} className="min-w-0 space-y-4">
          {'folder' in context && !words ? (
            <BotToolExecutionContext context={context} host={host} />
          ) : null}
          {!saved && (!heading || !expanded || unread || pending || pasteError || many) ? (
            <BotToolSourceField
              value={source}
              onChange={(text, pasted) => {
                setSource(text)
                if (pasted) {
                  readSource(text)
                }
              }}
              invalid={Boolean(pasteError) && !unread}
              autoFocus={!initial}
              hintHidden={many}
              words={words}
            />
          ) : null}
          {many && found ? (
            <BotToolPastedServers
              servers={found}
              checked={checked}
              taken={taken}
              onCheckedChange={(name, on) =>
                setChecked((current) => {
                  const next = new Set(current)
                  if (on) {
                    next.add(name)
                  } else {
                    next.delete(name)
                  }
                  return next
                })
              }
            />
          ) : null}
          {pending ? (
            <BotToolPasteDecision
              onUsePaste={() => apply(source)}
              onKeepDetails={() => {
                clearSource()
                setExpanded(true)
              }}
            />
          ) : null}
          <div className="!mb-2" hidden={many}>
            <Button
              type="button"
              variant="disclosure"
              size="sm"
              aria-expanded={expanded}
              aria-controls={expanded ? 'bot-tool-details' : undefined}
              onClick={(event) => {
                const button = event.currentTarget
                if (unread) {
                  readSource(source)
                }
                setExpanded(!expanded)
                if (heading && !expanded) {
                  requestAnimationFrame(() => button.scrollIntoView({ block: 'start' }))
                }
              }}
              className="-ml-2"
            >
              {t('settings.bots.tools.details.disclosure', 'Edit details')}
              <ChevronDown
                className={cn('size-4 transition-transform', expanded && 'rotate-180')}
              />
            </Button>
          </div>
          {expanded && !many ? (
            <div
              id="bot-tool-details"
              ref={detailsRef}
              onFocus={(event) => {
                // Reading as a button is pressed could move it out from under the click.
                if (unread && !event.target.matches('button')) {
                  readSource(source)
                }
              }}
              onClickCapture={readBeforeEdit}
              onKeyDownCapture={readBeforeEdit}
            >
              <BotToolDetailsFields
                forBot={!words}
                draft={draft}
                focusName={Boolean(saved)}
                onChange={(next) => {
                  if (!pending && addressChanged(draft, next)) {
                    clearSource()
                  }
                  setDraft(next)
                  setManual(true)
                  setTouched(true)
                  setPasteError(null)
                  setError(null)
                }}
              />
            </div>
          ) : null}
          {collision ? (
            <BotToolNameCollision
              name={draft.name}
              taken={taken}
              nameTaken={words?.nameTaken}
              onUseName={(name) => {
                setDraft({ ...draft, name })
                setManual(true)
                setTouched(true)
                setExpanded(true)
              }}
            />
          ) : null}
          {!unread && (pasteError || error || showInvalid) ? (
            <p className="text-xs text-destructive" role="alert">
              {pasteError ?? error ?? invalid}
            </p>
          ) : null}
          {showHomePathHint ? (
            <p className="text-xs text-muted-foreground" role="status">
              {t(
                'settings.bots.tools.details.homePathHint',
                'Orca leaves ~ unchanged in arguments and environment variables. If the server doesn’t expand it, use the full path on the computer running the server.'
              )}
            </p>
          ) : null}
          {commandWarned ? <CommandWarning host={host} /> : null}
        </fieldset>
      </div>
      <BotToolEditorFooter
        busy={busy}
        canSubmit={canSubmit}
        editing={Boolean(saved)}
        addCount={many ? picked.length : null}
        onCancel={onCancel}
      />
    </form>
  )
}
