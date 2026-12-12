import { useFieldError } from '@/components/ui/field-error'
import { useRef, useState } from 'react'
import { ArrowUpRight, ExternalLink, Pencil, Plus, Search, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  SETTINGS_INSET_ROW_RULES,
  SettingsInsetGroup
} from '@/components/bots/settings-view/BotSettingsRows'
import { SettingsGroupScrollRows } from '../section-layout/SettingsGroup'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { botMemoryFactLine } from '../../../../../shared/bot-memory-fact-line'
import {
  BOT_MEMORY_INDEX_LINE_CAP,
  type BotMemoryFact,
  botMemorySourceLink,
  countBotMemoryLines,
  findBotMemoryFact,
  parseBotMemoryFacts
} from '../../../../../shared/bot-memory-lines'
import { botMemoryFactHasWords } from '../../../../../shared/bot-memory-quick-add'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { toast } from 'sonner'
import { botErrorMessage } from '@/components/bots/core/bot-presentation'
import type { BotHomeFile } from './use-bot-home-file'
import { useSaveBeforeWindowClose } from '@/app-shell/shutdown/use-save-before-window-close'
import { useSaveOnClose } from '@/app-shell/shutdown/use-save-on-close'

function shortDate(date: string, formatter: Intl.DateTimeFormat): string {
  const [year, month, day] = date.split('-').map(Number)
  return formatter.format(new Date(year, month - 1, day))
}

function FactSource({ source }: { source: string }): React.JSX.Element {
  const t = useTranslate()
  const { text, url } = botMemorySourceLink(source)
  const label = t('settings.bots.memorySource', 'From {{source}}', { source: text })
  if (!url) {
    return <span className="truncate">{label}</span>
  }
  return (
    <button
      type="button"
      className="inline-flex min-w-0 items-center gap-0.5 truncate rounded-sm hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      onClick={(event) => openAppHttpLink(url, { event })}
    >
      <span className="truncate">{label}</span>
      <ArrowUpRight className="size-2.5 shrink-0 opacity-75" />
    </button>
  )
}

/** Changes to MEMORY.md, made on the bot's host so each is one history row and no turn end undoes
 *  it. `fact` names a fact by its words as the list shows them, `line` by its whole line. */
export type BotMemoryEdits = {
  add: (text: string) => Promise<void>
  reword: (fact: string, text: string) => Promise<void>
  forget: (line: string) => Promise<void>
}

type MemoryRun = 'edit' | 'add' | 'forget'

/** MEMORY.md one fact per row inside an inset card, with an always-ready Quick-Add composer on top. */
export function BotMemoryList({
  file,
  edits,
  onOpenAsFile
}: {
  file: Pick<BotHomeFile, 'refresh'> & { disk: string }
  edits: BotMemoryEdits
  onOpenAsFile?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const dayFormat = new Intl.DateTimeFormat(intlLocale, { month: 'short', day: 'numeric' })
  const [quickAdd, setQuickAdd] = useState('')
  const [query, setQuery] = useState('')
  // An edit names its fact by content: the bot may move or remove lines while the owner types.
  const [editing, setEditing] = useState<BotMemoryFact | null>(null)
  const [draft, setDraft] = useState('')
  const [running, setRunning] = useState<readonly MemoryRun[]>([])
  const saving = running.length > 0
  const facts = parseBotMemoryFacts(file.disk)
  const needle = query.trim().toLowerCase()
  const lines = countBotMemoryLines(file.disk)
  const pct = Math.min(100, (lines / BOT_MEMORY_INDEX_LINE_CAP) * 100)
  // An edited fact the bot removed is saved as a new one, shown at the top of the list.
  const edited = editing ? findBotMemoryFact(file.disk, editing) : undefined
  const editorOnTop = editing !== null && edited === undefined
  // The fact being edited stays visible so a query typed meanwhile cannot hide the editor.
  const shown = facts.filter(
    (fact) => edited?.line === fact.line || fact.text.toLowerCase().includes(needle)
  )

  // Applied by fact on the host, so a line the bot moved meanwhile is still the one edited; a
  // failure keeps the editor open with the draft.
  const lastRun = useRef<Promise<void>>(null)
  const run = (
    kind: MemoryRun,
    change: () => Promise<void>,
    onSaved?: () => void
  ): Promise<void> => {
    const apply = async (): Promise<void> => {
      setRunning((current) => [...current, kind])
      const finish = (): void =>
        setRunning((current) => current.toSpliced(current.indexOf(kind), 1))
      try {
        await change()
      } catch (error) {
        toast.error(botErrorMessage(error))
        // Refused text is unsaved again at once, so closing during the refresh still sends it.
        finish()
        await file.refresh()
        return
      }
      await file.refresh()
      // In one update, so a saved draft never looks unsaved and is sent again.
      onSaved?.()
      finish()
    }
    return (lastRun.current = apply())
  }

  const [editAttempted, setEditAttempted] = useState(false)
  const [addAttempted, setAddAttempted] = useState(false)
  const noWords = t('settings.bots.memoryNoFact', 'Add some words first.')
  const editError = useFieldError(editAttempted && !botMemoryFactHasWords(draft) && noWords)
  const addError = useFieldError(addAttempted && !botMemoryFactHasWords(quickAdd) && noWords)
  // The fact to open once the save under way is done.
  const nextFactRef = useRef<BotMemoryFact | null>(null)
  const showEditor = (fact: BotMemoryFact): void => {
    setEditAttempted(false)
    setEditing(fact)
    setDraft(fact.text)
  }
  const closeEditor = (): void => {
    nextFactRef.current = null
    setEditing(null)
  }

  const sendQuickAdd = (): Promise<void> => edits.add(quickAdd.trim())
  const saveQuickAdd = (): Promise<void> =>
    run('add', sendQuickAdd, () => {
      setQuickAdd((current) => (current === quickAdd ? '' : current))
      setQuery('')
    })
  const submitQuickAdd = (): void => {
    setAddAttempted(!botMemoryFactHasWords(quickAdd))
    if (!saving && botMemoryFactHasWords(quickAdd)) {
      void saveQuickAdd()
    }
  }

  const sendEdit = (): Promise<void> =>
    edited ? edits.reword(edited.text, draft) : edits.add(draft)
  const saveEdit = (next: BotMemoryFact | null = null): Promise<void> => {
    nextFactRef.current = next
    return run('edit', sendEdit, () =>
      nextFactRef.current ? showEditor(nextFactRef.current) : setEditing(null)
    )
  }
  const submitEdit = (): void => {
    setEditAttempted(true)
    if (editing && !saving && botMemoryFactHasWords(draft)) {
      void saveEdit()
    }
  }

  // Closing (Back, Escape, another bot) saves open drafts, as Soul's editor does.
  const unsavedEdit =
    editing !== null &&
    !running.includes('edit') &&
    botMemoryFactHasWords(draft) &&
    draft !== editing.text
  const unsavedQuickAdd = !running.includes('add') && botMemoryFactHasWords(quickAdd)
  // Moving on to another fact saves the open edit too, before its editor gives way.
  const openEdit = (fact: BotMemoryFact): void => {
    if (unsavedEdit) {
      void saveEdit(fact)
    } else if (running.includes('edit')) {
      nextFactRef.current = fact
    } else {
      showEditor(fact)
    }
  }
  useSaveOnClose(
    unsavedEdit || unsavedQuickAdd
      ? () => {
          for (const send of [unsavedEdit && sendEdit, unsavedQuickAdd && sendQuickAdd]) {
            if (send) {
              void send().catch((error: unknown) => toast.error(botErrorMessage(error)))
            }
          }
        }
      : null
  )

  useSaveBeforeWindowClose(`${draft}\0${quickAdd}`, async () => {
    await Promise.all([
      lastRun.current,
      unsavedEdit && saveEdit(),
      unsavedQuickAdd && saveQuickAdd()
    ])
  })

  const editor = (
    <div data-inset-row="" className="space-y-2 bg-background/80 p-2.5 dark:bg-input/40">
      <Textarea
        autoFocus
        aria-label={t('settings.bots.memoryFact', 'Memory')}
        {...editError.props}
        value={draft}
        readOnly={saving}
        rows={2}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            submitEdit()
          } else if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
            event.stopPropagation()
            closeEditor()
          }
        }}
      />
      {editError.hint}
      <div className="flex justify-end gap-1">
        <Button type="button" size="xs" variant="ghost" onClick={closeEditor}>
          {t('settings.bots.cancel', 'Cancel')}
        </Button>
        <Button type="button" size="xs" disabled={saving} onClick={() => submitEdit()}>
          {t('settings.bots.save', 'Save')}
        </Button>
      </div>
    </div>
  )

  const openAsFileLabel = t('bots.settingsView.openAsFile', 'Open as file')
  const editLabel = t('settings.bots.editMemory', 'Edit')
  const forgetLabel = t('settings.bots.forget', 'Forget')

  return (
    <div className="flex flex-col gap-3.5">
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('settings.bots.searchMemory', 'Search memory')}
          aria-label={t('settings.bots.searchMemory', 'Search memory')}
          density="compact"
          inset="leadingIcon"
        />
      </div>
      <div className="flex h-9 items-center gap-2 rounded-lg border border-border bg-background px-3 shadow-xs transition-colors focus-within:border-ring has-aria-invalid:border-destructive dark:bg-input/50">
        <Plus className="size-3.5 shrink-0 text-muted-foreground" />
        <input
          type="text"
          aria-label={t('settings.bots.addMemory', 'Add memory')}
          placeholder={t('settings.bots.addMemoryPlaceholder', 'Remember something new…')}
          {...addError.props}
          value={quickAdd}
          readOnly={saving}
          onChange={(event) => setQuickAdd(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault()
              submitQuickAdd()
            } else if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
              if (quickAdd !== '') {
                event.preventDefault()
                event.stopPropagation()
                setQuickAdd('')
              }
              event.currentTarget.blur()
            }
          }}
          className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground"
        />
        {botMemoryFactHasWords(quickAdd) ? (
          <Button type="button" size="xs" disabled={saving} onClick={() => submitQuickAdd()}>
            {t('settings.bots.save', 'Save')}
          </Button>
        ) : null}
      </div>

      {addError.hint}
      <SettingsInsetGroup
        title={
          <span className="inline-flex items-center gap-1">
            <span className="font-mono text-2xs">MEMORY.md</span>
            {onOpenAsFile ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="muted-field-icon"
                    size="icon-xs"
                    aria-label={openAsFileLabel}
                    onClick={onOpenAsFile}
                  >
                    <ExternalLink className="size-3" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={4}>
                  {openAsFileLabel}
                </TooltipContent>
              </Tooltip>
            ) : null}
          </span>
        }
        action={
          <div className="flex items-center gap-2 text-2xs text-muted-foreground">
            <span className="tabular-nums">
              {t('settings.bots.memoryLines', '{{count}} / {{cap}} lines', {
                count: lines,
                cap: BOT_MEMORY_INDEX_LINE_CAP
              })}
            </span>
            <div className="h-1 w-10 overflow-hidden rounded-full bg-foreground/10">
              <div
                className="h-full rounded-full bg-foreground/60 transition-[width]"
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        }
      >
        {editorOnTop ? editor : null}
        {facts.length === 0 && !editorOnTop ? (
          <p className="px-3 py-3 text-xs text-muted-foreground">
            {t('settings.bots.memoryEmpty', 'No facts saved yet.')}
          </p>
        ) : null}
        {facts.length > 0 && shown.length === 0 ? (
          <p className="px-3 py-3 text-xs text-muted-foreground">
            {t('settings.bots.memoryNoMatch', 'No memory matches your search.')}
          </p>
        ) : null}
        <SettingsGroupScrollRows
          rowCount={shown.length}
          label={t('settings.bots.memory', 'Memory')}
          inset
          rowsClassName={SETTINGS_INSET_ROW_RULES}
        >
          {shown.map((fact) =>
            edited?.line === fact.line ? (
              <div key={fact.line} data-inset-row="">
                {editor}
              </div>
            ) : (
              <div
                key={fact.line}
                data-inset-row=""
                className="group relative px-3 py-2 transition-colors hover:bg-accent/50"
              >
                <button
                  type="button"
                  className="block w-full text-left text-[13px] leading-[18.5px] text-foreground focus-visible:outline-none"
                  onClick={() => openEdit(fact)}
                >
                  {fact.text}
                </button>
                {fact.date || fact.source ? (
                  <div className="mt-1 flex items-center gap-1.5 text-2xs text-muted-foreground">
                    {fact.date ? (
                      <span className="shrink-0 tabular-nums">
                        {shortDate(fact.date, dayFormat)}
                      </span>
                    ) : null}
                    {fact.date && fact.source ? <span aria-hidden>·</span> : null}
                    {fact.source ? <FactSource source={fact.source} /> : null}
                  </div>
                ) : null}
                <div className="pointer-events-none absolute top-1.5 right-2 flex items-center gap-0.5 rounded-md bg-sidebar/90 pl-1.5 opacity-0 motion-safe:[transition:opacity_150ms_cubic-bezier(0.4,0,0.2,1),backdrop-filter_150ms_step-end] group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-focus-within:backdrop-blur-xs motion-safe:group-focus-within:[transition:opacity_150ms_cubic-bezier(0.4,0,0.2,1),backdrop-filter_0ms] group-hover:pointer-events-auto group-hover:opacity-100 group-hover:backdrop-blur-xs motion-safe:group-hover:[transition:opacity_150ms_cubic-bezier(0.4,0,0.2,1),backdrop-filter_0ms]">
                  <Button
                    type="button"
                    variant="muted-field-icon"
                    size="icon-xs"
                    aria-label={editLabel}
                    title={editLabel}
                    onClick={() => openEdit(fact)}
                  >
                    <Pencil className="size-3" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost-destructive"
                    size="icon-xs"
                    aria-label={forgetLabel}
                    title={forgetLabel}
                    onClick={() =>
                      void run('forget', () => edits.forget(botMemoryFactLine(file.disk, fact)))
                    }
                  >
                    <Trash2 className="size-3" />
                  </Button>
                </div>
              </div>
            )
          )}
        </SettingsGroupScrollRows>
      </SettingsInsetGroup>
    </div>
  )
}
