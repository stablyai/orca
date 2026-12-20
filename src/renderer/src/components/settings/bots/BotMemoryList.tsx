import { useFieldError } from '@/components/ui/field-error'
import { useState } from 'react'
import { ArrowUpRight, ExternalLink, Pencil, Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  SETTINGS_INSET_ROW_RULES,
  SettingsInsetGroup
} from '@/components/bots/settings-view/BotSettingsRows'
import { SettingsGroupScrollRows } from '../section-layout/SettingsGroup'
import { getIntlLocale } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import {
  BOT_MEMORY_INDEX_LINE_CAP,
  addBotMemoryFact,
  type BotMemoryFact,
  botMemoryDate,
  botMemorySourceLink,
  countBotMemoryLines,
  dropBotMemoryFact,
  findBotMemoryFact,
  parseBotMemoryFacts
} from '../../../../../shared/bot-memory-lines'
import { botMemoryFactHasWords } from '../../../../../shared/bot-memory-quick-add'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { toast } from 'sonner'
import { botErrorMessage } from '@/components/bots/bot-presentation'
import {
  useBotMemoryWrite,
  useBotSettingsLeaveGuard,
  useBotSettingsLeaveNotice
} from '@/components/bots/settings-view/bot-settings-leave-guard'
import type { BotHomeFile } from './use-bot-home-file'
import { type MemoryChange, useInlineMemoryDraft, useMemoryDraft } from './use-memory-draft'
import { useSaveOnClose } from './use-save-on-close'

function shortDate(date: string): string {
  const [year, month, day] = date.split('-').map(Number)
  return new Date(year, month - 1, day).toLocaleDateString(getIntlLocale(), {
    month: 'short',
    day: 'numeric'
  })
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
 *  it. `fact` names a fact by its words as the list shows them. */
export type BotMemoryEdits = {
  add: (text: string) => Promise<void>
  reword: (fact: string, text: string) => Promise<void>
  forget: (fact: string) => Promise<boolean>
}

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
  const quick = useMemoryDraft()
  const { text: quickAdd, update: setQuickAdd } = quick
  // An edit names its fact by content: the bot may move or remove lines while the owner types.
  const [editing, setEditing] = useState<BotMemoryFact | null>(null)
  const [writes, setWrites] = useState(0)
  const saving = writes > 0
  const facts = parseBotMemoryFacts(file.disk)
  const lines = countBotMemoryLines(file.disk)
  const pct = Math.min(100, (lines / BOT_MEMORY_INDEX_LINE_CAP) * 100)
  // An edited fact the bot removed is saved as a new one, shown at the top of the list.
  const edited = editing ? findBotMemoryFact(file.disk, editing) : undefined
  const inline = useInlineMemoryDraft(file.disk, facts, edited, () => setEditing(null))
  const { text: draft, update: setDraft } = inline
  const editorOnTop = editing !== null && edited === undefined

  // Applied by fact on the host, so a line the bot moved meanwhile is still the one edited; a
  // failure keeps the editor open with the draft.
  const run = async (
    change: MemoryChange,
    submitted?: React.RefObject<MemoryChange | null>
  ): Promise<boolean> => {
    if (submitted?.current) {
      return false
    }
    if (submitted) {
      submitted.current = change
    }
    setWrites((count) => count + 1)
    try {
      await write(change)
    } catch (error) {
      if (submitted?.current === change) {
        submitted.current = null
      }
      toast.error(botErrorMessage(error))
      return false
    } finally {
      setWrites((count) => count - 1)
      await file.refresh()
    }
    return !submitted || submitted.current === change
  }

  const [editAttempted, setEditAttempted] = useState(false)
  const [addAttempted, setAddAttempted] = useState(false)
  const noWords = t('settings.bots.memoryNoFact', 'Add some words first.')
  const editError = useFieldError(editAttempted && !botMemoryFactHasWords(draft) && noWords)
  const addError = useFieldError(addAttempted && !botMemoryFactHasWords(quickAdd) && noWords)
  const openEdit = (fact: BotMemoryFact): void => {
    setEditAttempted(false)
    setEditing(fact)
    setDraft(fact.text)
  }

  const submitQuickAdd = async (): Promise<void> => {
    setAddAttempted(!botMemoryFactHasWords(quickAdd))
    if (saving || !botMemoryFactHasWords(quickAdd)) {
      return
    }
    quick.forgetting.current.clear()
    if (await run(() => edits.add(quickAdd.trim()), quick.submitted)) {
      setQuickAdd('')
    }
  }

  const submitEdit = async (): Promise<void> => {
    setEditAttempted(true)
    if (!editing || saving || !botMemoryFactHasWords(draft)) {
      return
    }
    inline.forgetting.current.clear()
    const saved = await run(
      () => (edited ? edits.reword(edited.text, draft) : edits.add(draft)),
      inline.submitted
    )
    if (saved) {
      setEditing(null)
    }
  }

  // Either editor can still have a draft while the other saves.
  const unsavedEdit = editing !== null && botMemoryFactHasWords(draft) && draft !== editing.text
  const unsavedQuickAdd = botMemoryFactHasWords(quickAdd)
  const blocked = saving || unsavedEdit || unsavedQuickAdd
  const notice = useBotSettingsLeaveNotice(blocked)
  const write = useBotMemoryWrite(notice)
  useBotSettingsLeaveGuard(async (destination) => {
    if (destination !== 'suggestions' || !blocked) {
      return true
    }
    toast.info(t('settings.bots.memory', 'Memory'), {
      id: notice,
      description: t('settings.bots.unsaved', 'Unsaved')
    })
    return false
  })

  const forget = async (fact: BotMemoryFact): Promise<void> => {
    const change = async () => {
      const release = () => {
        quick.forgetting.current.delete(change)
        inline.forgetting.current.delete(change)
      }
      try {
        if (!(await edits.forget(fact.text))) {
          release()
        } else if (inline.forgetting.current.has(change)) {
          inline.forgetting.current.set(change, { fact: fact.text, retained: false })
        }
      } catch (error) {
        release()
        throw error
      }
    }
    const lines = file.disk.split(/\r?\n/)
    const matches = (line: string) => dropBotMemoryFact(line, fact.text).dropped > 0
    // Forget can interpret a literal bullet or date in the displayed words as markup.
    if (matches(lines[fact.line])) {
      const added = (text: string) => addBotMemoryFact('', text, botMemoryDate(new Date()))
      if (unsavedQuickAdd && matches(added(quickAdd))) {
        quick.forgetting.current.set(change, null)
      }
      if (unsavedEdit && inline.matches(fact.text)) {
        inline.forgetting.current.set(change, null)
      }
    }
    await run(change)
    if (quick.forgetting.current.has(change)) {
      setQuickAdd('')
    }
    if (inline.forgetting.current.get(change)) {
      inline.refreshed()
    }
  }

  const saveOnClose = (change: MemoryChange): void => {
    void write(change).catch((error: unknown) => toast.error(botErrorMessage(error)))
  }

  // Closing (Back, Escape, another bot) saves open drafts, as Soul's editor does.
  useSaveOnClose(
    unsavedEdit || unsavedQuickAdd
      ? () => {
          const edit = unsavedEdit && inline.editOnClose()
          if (edit) {
            const { fact, text } = edit
            saveOnClose(() => (fact === undefined ? edits.add(text) : edits.reword(fact, text)))
          }
          if (unsavedQuickAdd && quick.canSaveOnClose()) {
            saveOnClose(() => edits.add(quickAdd.trim()))
          }
        }
      : null
  )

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
            void submitEdit()
          } else if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
            event.stopPropagation()
            setEditing(null)
          }
        }}
      />
      {editError.hint}
      <div className="flex justify-end gap-1">
        <Button type="button" size="xs" variant="ghost" onClick={() => setEditing(null)}>
          {t('settings.bots.cancel', 'Cancel')}
        </Button>
        <Button type="button" size="xs" disabled={saving} onClick={() => void submitEdit()}>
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
              void submitQuickAdd()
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
          <Button type="button" size="xs" disabled={saving} onClick={() => void submitQuickAdd()}>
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
        <SettingsGroupScrollRows
          rowCount={facts.length}
          label={t('settings.bots.memory', 'Memory')}
          inset
          rowsClassName={SETTINGS_INSET_ROW_RULES}
        >
          {facts.map((fact) =>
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
                      <span className="shrink-0 tabular-nums">{shortDate(fact.date)}</span>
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
                    onClick={() => void forget(fact)}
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
