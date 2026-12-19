import { useTranslate } from '@/i18n/use-translate'
import React, { useEffect, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/class-names'
import {
  botToolNameFrom,
  freeBotToolName,
  type BotToolContext,
  type BotToolDetails,
  type BotToolInput,
  type BotToolServer
} from '../../../../shared/bot-tools'
import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import { isBotToolUrlPaste, parseBotToolPaste } from '../../../../shared/bot-tool-paste'
import { botToolErrorMessage } from './bot-tools-client'
import { botAgentLabel } from './bot-presentation'
import {
  botToolDraftError,
  botToolDraftInput,
  draftFromServer,
  emptyBotToolDraft
} from '../../../../shared/bots/bot-tool-draft'
import { BotToolDetailsFields } from './BotToolDetailsFields'
import { BotToolPastedServers } from './BotToolPastedServers'

/** The editor outside a bot (Settings › MCP servers): its own words, and no bot facts. */
export type BotToolEditorWords = {
  sourceLabel: string
  sourceHint: string
  nameTaken: (name: string) => string
}

// The source field as a growing box, for a pasted config: the input's look, many lines.
const SOURCE_BOX =
  'block max-h-60 min-h-9 w-full resize-none rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-xs outline-none [field-sizing:content] placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:border-destructive dark:bg-input/30 data-[code=true]:font-mono data-[code=true]:text-xs'

export function BotToolEditor({
  heading,
  context,
  host,
  saved,
  taken,
  onSave,
  onCancel,
  onSavingChange,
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
  /** `generatedName`: the name is still the one made up from a pasted URL, not one the user chose. */
  onSave: (input: BotToolInput, meta: { generatedName: boolean }) => Promise<void>
  onCancel: () => void
  onSavingChange?: (saving: boolean) => void
  words?: BotToolEditorWords
  /** The servers a paste names; one by default. */
  parsePaste?: (text: string) => BotToolServer[]
  /** Adds the servers left checked from a paste that named several. */
  onSaveMany?: (inputs: BotToolInput[]) => Promise<void>
  /** A new server's details to start from, e.g. a catalog app that needs a token header. */
  initial?: BotToolServer
}): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState(() =>
    saved ? draftFromServer(saved.server) : initial ? draftFromServer(initial) : emptyBotToolDraft()
  )
  const [source, setSource] = useState('')
  const [manual, setManual] = useState(Boolean(saved ?? initial))
  const [touched, setTouched] = useState(false)
  const [pending, setPending] = useState(false)
  const [expanded, setExpanded] = useState(Boolean(saved ?? initial))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pasteError, setPasteError] = useState<string | null>(null)
  // A paste naming several servers, and the names left checked.
  const [found, setFound] = useState<BotToolServer[] | null>(null)
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set())
  const [generatedName, setGeneratedName] = useState<string | null>(null)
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

  // A name already taken (before, or by an earlier try of this paste) is never added again.
  const picked =
    found?.filter((server) => checked.has(server.name) && !taken.has(server.name)) ?? []
  const many = found !== null && onSaveMany !== undefined
  const collision = !many && taken.has(draft.name)
  // A made-up name stays one the server can replace: its next free name comes from the URL's base.
  const freeName = () =>
    freeBotToolName(
      draft.name === generatedName && draft.url ? botToolNameFrom(draft.url) : draft.name,
      taken
    )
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

  const apply = (text: string) => {
    setPending(false)
    setManual(false)
    setError(null)
    setFound(null)
    setGeneratedName(null)
    try {
      const servers = parsePaste ? parsePaste(text) : [parseBotToolPaste(text, context.platform, t)]
      if (servers.length > 1) {
        setFound(servers)
        setChecked(new Set(servers.map((server) => server.name)))
        setDraft(emptyBotToolDraft())
      } else {
        const nextDraft = servers[0] ? draftFromServer(servers[0]) : emptyBotToolDraft()
        setDraft(nextDraft)
        setGeneratedName(servers[0] && isBotToolUrlPaste(text) ? servers[0].name : null)
        if (servers[0] && botToolDraftError(nextDraft, context.platform, t, saved)) {
          setExpanded(true)
          setTouched(true)
        }
      }
      setPasteError(null)
    } catch (caught) {
      setDraft(emptyBotToolDraft())
      setPasteError(
        caught instanceof Error
          ? caught.message
          : t('bots.tools.pasteInvalid', 'The paste is invalid.')
      )
    }
  }
  const changeSource = (text: string): void => {
    setSource(text)
    if (manual) {
      setPending(true)
      setPasteError(null)
    } else {
      apply(text)
    }
  }
  const canSubmitUntouchedInitial = Boolean(initial) && !touched && !many
  return (
    <form
      className={cn('flex min-h-0 min-w-0 flex-col gap-4', heading && 'flex-1')}
      onSubmit={(event) => {
        event.preventDefault()
        if (busy || pending || pasteError || collision) {
          return
        }
        if (invalid) {
          setTouched(true)
          return
        }
        setBusy(true)
        onSavingChange?.(true)
        setError(null)
        const saving =
          many && found
            ? onSaveMany(picked.map((server) => botToolDraftInput(draftFromServer(server))))
            : onSave(botToolDraftInput(draft), {
                generatedName: generatedName !== null && draft.name === generatedName
              })
        void saving
          .catch((caught: unknown) => setError(botToolErrorMessage(caught)))
          .finally(() => {
            setBusy(false)
            onSavingChange?.(false)
          })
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
            <p className="text-xs text-muted-foreground">
              {host
                ? t('settings.bots.tools.details.executionContextOnHost', '{{agent}} · {{host}}', {
                    agent: botAgentLabel(context.agent),
                    host
                  })
                : t('settings.bots.tools.details.executionContext', '{{agent}} · This computer', {
                    agent: botAgentLabel(context.agent)
                  })}
              <br />
              {t('settings.bots.tools.details.workingFolder', 'Working folder:')}{' '}
              <span className="break-all font-mono">{context.folder}</span>
            </p>
          ) : null}
          {!saved && (!heading || !expanded || pending || pasteError || many) ? (
            <div className="space-y-2">
              <Label htmlFor="bot-tool-source">
                {words?.sourceLabel ??
                  t('settings.bots.tools.details.sourceLabel', 'Server URL or start command')}
              </Label>
              {words ? (
                <ImeTextarea
                  id="bot-tool-source"
                  autoFocus={!initial}
                  rows={1}
                  spellCheck={false}
                  value={source}
                  data-code={/\n/.test(source)}
                  aria-invalid={Boolean(pasteError)}
                  placeholder={t('settings.bots.tools.sourcePlaceholder', 'https://… or npx …')}
                  className={SOURCE_BOX}
                  onChange={(event) => changeSource(event.target.value)}
                />
              ) : (
                <Input
                  id="bot-tool-source"
                  autoFocus={!initial}
                  value={source}
                  aria-invalid={Boolean(pasteError)}
                  placeholder={t('settings.bots.tools.sourcePlaceholder', 'https://… or npx …')}
                  onChange={(event) => changeSource(event.target.value)}
                />
              )}
              <p hidden={many} className="text-xs text-muted-foreground">
                {words?.sourceHint ??
                  t(
                    'settings.bots.tools.details.sourceHint',
                    'Paste a server URL or start command, or enter the details yourself.'
                  )}
              </p>
            </div>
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
            <div className="space-y-2 rounded-md border border-border p-3" role="status">
              <p className="text-sm">
                {t(
                  'settings.bots.tools.details.pasteDecision',
                  'You’ve edited the details. Applying this paste will replace those edits.'
                )}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="secondary" onClick={() => apply(source)}>
                  {t('settings.bots.tools.details.usePaste', 'Use this paste')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setPending(false)
                    setSource('')
                    setPasteError(null)
                    setExpanded(true)
                  }}
                >
                  {t('settings.bots.tools.details.keepDetails', 'Keep my details')}
                </Button>
              </div>
            </div>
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
            <div id="bot-tool-details" ref={detailsRef}>
              <BotToolDetailsFields
                forBot={!words}
                draft={draft}
                focusName={Boolean(saved)}
                onChange={(next) => {
                  setDraft(next)
                  // Any typing in the name makes it the user's, even typed back to the made-up one.
                  if (next.name !== draft.name) {
                    setGeneratedName(null)
                  }
                  setManual(true)
                  setTouched(true)
                  if (!pending) {
                    setSource('')
                  }
                  setPasteError(null)
                  setError(null)
                }}
              />
            </div>
          ) : null}
          {collision ? (
            <div className="space-y-2" role="alert">
              <p className="text-xs text-destructive">
                {words
                  ? words.nameTaken(draft.name)
                  : t(
                      'settings.bots.tools.details.nameTaken',
                      'A tool named {{name}} already exists. Choose another name.',
                      { name: draft.name }
                    )}
              </p>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  const free = freeName()
                  if (draft.name === generatedName) {
                    setGeneratedName(free)
                  }
                  setDraft({ ...draft, name: free })
                  setManual(true)
                  setTouched(true)
                  setExpanded(true)
                }}
              >
                {t('settings.bots.tools.details.useName', 'Use {{name}}', {
                  name: freeName()
                })}
              </Button>
            </div>
          ) : null}
          {pasteError || error || showInvalid ? (
            <p className="text-xs text-destructive" role="alert">
              {pasteError ?? error ?? invalid}
            </p>
          ) : null}
          {draft.mode === 'command' && !words ? (
            <p className="text-xs text-muted-foreground">
              {host
                ? t(
                    'settings.bots.tools.details.commandWarningOnHost',
                    'The command runs in this bot’s home folder on {{host}}. Adding or saving can start it during the native check. Only add software you trust.',
                    { host }
                  )
                : t(
                    'settings.bots.tools.details.commandWarning',
                    'The command runs in this bot’s home folder on this computer. Adding or saving can start it during the native check. Only add software you trust.'
                  )}
            </p>
          ) : null}
        </fieldset>
      </div>
      <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-border pt-3">
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onCancel}>
          {t('settings.bots.tools.details.cancel', 'Cancel')}
        </Button>
        <Button
          type="submit"
          size="sm"
          disabled={
            busy ||
            pending ||
            Boolean(pasteError) ||
            collision ||
            (Boolean(invalid) && !canSubmitUntouchedInitial)
          }
        >
          {busy
            ? t('settings.bots.tools.details.saving', 'Saving…')
            : saved
              ? t('settings.bots.tools.details.save', 'Save changes')
              : many
                ? t('settings.mcpServers.custom.addMany', 'Add {{count}} servers', {
                    count: picked.length,
                    defaultValue_one: 'Add {{count}} server'
                  })
                : t('settings.bots.tools.addButton', 'Add')}
        </Button>
      </div>
    </form>
  )
}
