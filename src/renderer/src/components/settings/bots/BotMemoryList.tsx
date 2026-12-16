import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowUpRight, ExternalLink, Pencil, Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { SettingsInsetGroup } from '@/components/bots/settings-view/BotSettingsRows'
import { getIntlLocale } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import {
  BOT_MEMORY_INDEX_LINE_CAP,
  type BotMemoryFact,
  botMemorySourceLink,
  countBotMemoryLines,
  editBotMemoryFact,
  findBotMemoryFact,
  parseBotMemoryFacts
} from '../../../../../shared/bot-memory-lines'
import { botMemoryFactHasWords } from '../../../../../shared/bot-memory-quick-add'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { toast } from 'sonner'
import { botErrorMessage } from '@/components/bots/bot-presentation'
import type { BotHomeFile } from './use-bot-home-file'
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
  forget: (fact: string) => Promise<void>
}

function focusEditor(node: HTMLTextAreaElement | null): void {
  if (node && document.activeElement === document.body) {
    node.focus()
  }
}

function findFocusTarget(facts: BotMemoryFact[], target: BotMemoryFact): BotMemoryFact | undefined {
  const matches = facts.filter((fact) => fact.text === target.text)
  if (matches.length === 1) {
    return matches[0]
  }
  const same = matches.filter((fact) => fact.date === target.date && fact.source === target.source)
  return same.length === 1 ? same[0] : undefined
}

type MemoryAction = 'quickAdd' | 'edit' | 'forget'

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
  const [quickAdd, setQuickAdd] = useState('')
  // An edit names its fact by content: the bot may move or remove lines while the owner types.
  const [editing, setEditing] = useState<BotMemoryFact | null>(null)
  const [draft, setDraft] = useState('')
  const [pending, setPending] = useState<MemoryAction | 'refreshAfterFailure' | null>(null)
  const saving = pending !== null
  const [returnTo, setReturnTo] = useState<BotMemoryFact | null>(null)
  const editButton = useRef<HTMLButtonElement>(null)
  const addInput = useRef<HTMLInputElement>(null)
  const facts = parseBotMemoryFacts(file.disk)
  const focusTarget = returnTo ? findFocusTarget(facts, returnTo) : undefined
  const lines = countBotMemoryLines(file.disk)
  const pct = Math.min(100, (lines / BOT_MEMORY_INDEX_LINE_CAP) * 100)
  // An edited fact the bot removed is saved as a new one, shown at the top of the list.
  const edited = editing ? findBotMemoryFact(file.disk, editing) : undefined
  const editorOnTop = editing !== null && edited === undefined

  useLayoutEffect(() => {
    if (returnTo && document.activeElement === document.body) {
      const control = editButton.current ?? addInput.current
      control?.focus({ preventScroll: true })
    }
  }, [returnTo])

  // Applied by fact on the host, so a line the bot moved meanwhile is still the one edited; a
  // failure keeps the editor open with the draft.
  const run = async (action: MemoryAction, change: () => Promise<void>): Promise<boolean> => {
    setPending(action)
    try {
      await change()
      return true
    } catch (error) {
      // Keep the controls busy during refresh, but let closing retry the failed draft.
      setPending('refreshAfterFailure')
      toast.error(botErrorMessage(error))
      return false
    } finally {
      await file.refresh()
      setPending(null)
    }
  }

  const openEdit = (fact: BotMemoryFact): void => {
    setReturnTo(null)
    setEditing(fact)
    setDraft(fact.text)
  }

  const closeEdit = (target = edited ?? editing): void => {
    setReturnTo(target)
    setEditing(null)
  }

  const submitQuickAdd = async (): Promise<void> => {
    if (saving || !botMemoryFactHasWords(quickAdd)) {
      return
    }
    const submitted = quickAdd
    const text = submitted.trim()
    if (await run('quickAdd', () => edits.add(text))) {
      setQuickAdd((current) => (current === submitted ? '' : current))
    }
  }

  const submitEdit = async (): Promise<void> => {
    if (!editing || saving || draft.trim() === '') {
      return
    }
    const saved = await run('edit', () =>
      edited ? edits.reword(edited.text, draft) : edits.add(draft)
    )
    if (saved) {
      // Resolve the same single-line text the host writes, including pasted line breaks.
      const [written] = parseBotMemoryFacts(editBotMemoryFact('', { ...editing, line: 0 }, draft))
      closeEdit(written ?? { ...editing, text: draft.trim() })
    }
  }

  // Closing (Back, Escape, another bot) saves open drafts, as Soul's editor does.
  const unsavedEdit =
    editing !== null && pending !== 'edit' && draft.trim() !== '' && draft !== editing.text
  const unsavedQuickAdd = pending !== 'quickAdd' && botMemoryFactHasWords(quickAdd)
  useSaveOnClose(
    unsavedEdit || unsavedQuickAdd
      ? () => {
          if (unsavedEdit) {
            void (edited ? edits.reword(edited.text, draft) : edits.add(draft)).catch(
              (error: unknown) => toast.error(botErrorMessage(error))
            )
          }
          if (unsavedQuickAdd) {
            void edits
              .add(quickAdd.trim())
              .catch((error: unknown) => toast.error(botErrorMessage(error)))
          }
        }
      : null
  )

  const editor = (
    <div data-inset-row="" className="space-y-2 bg-background/80 p-2.5 dark:bg-input/40">
      <Textarea
        ref={focusEditor}
        aria-label={t('settings.bots.memoryFact', 'Memory')}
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
            if (!saving) {
              closeEdit()
            }
          }
        }}
      />
      <div className="flex justify-end gap-1">
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={saving}
          onClick={() => closeEdit()}
        >
          {t('settings.bots.cancel', 'Cancel')}
        </Button>
        <Button
          type="button"
          size="xs"
          disabled={saving || draft.trim() === ''}
          onClick={() => void submitEdit()}
        >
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
      <div className="flex h-9 items-center gap-2 rounded-lg border border-border bg-background px-3 shadow-xs transition-colors focus-within:border-ring dark:bg-input/50">
        <Plus className="size-3.5 shrink-0 text-muted-foreground" />
        <Input
          ref={addInput}
          surface="embedded"
          density="row"
          type="text"
          aria-label={t('settings.bots.addMemory', 'Add memory')}
          placeholder={t('settings.bots.addMemoryPlaceholder', 'Remember something new…')}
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
            }
          }}
          className="min-w-0 flex-1"
        />
        {botMemoryFactHasWords(quickAdd) ? (
          <Button type="button" size="xs" disabled={saving} onClick={() => void submitQuickAdd()}>
            {t('settings.bots.save', 'Save')}
          </Button>
        ) : null}
      </div>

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
            <div className="h-1 w-10 overflow-hidden rounded-full bg-foreground/10 @max-[280px]/settings-view:hidden">
              <div
                className="h-full rounded-full bg-foreground/60 motion-safe:transition-[width]"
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
        {facts.map((fact) =>
          edited?.line === fact.line ? (
            <div key="memory-editor" data-inset-row="">
              {editor}
            </div>
          ) : (
            <div
              key={fact.line}
              data-inset-row=""
              className="group flex items-start gap-2 px-3 py-2 transition-colors hover:bg-accent"
            >
              <div className="min-w-0 flex-1">
                <button
                  ref={focusTarget === fact ? editButton : undefined}
                  type="button"
                  disabled={saving || editing !== null}
                  className="flex w-full items-start gap-2 rounded-sm text-left text-[13px] leading-[18px] wrap-anywhere text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => openEdit(fact)}
                >
                  <span className="sr-only">{editLabel} </span>
                  <span className="min-w-0 flex-1">{fact.text}</span>
                  <Pencil
                    aria-hidden
                    className="mt-1 size-3 shrink-0 text-muted-foreground opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
                  />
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
              </div>
              <div className="-mt-0.5 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost-destructive"
                      size="icon-xs"
                      disabled={saving || editing !== null}
                      aria-label={forgetLabel}
                      onClick={() => void run('forget', () => edits.forget(fact.text))}
                    >
                      <Trash2 className="size-3" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="top" sideOffset={4}>
                    {forgetLabel}
                  </TooltipContent>
                </Tooltip>
              </div>
            </div>
          )
        )}
      </SettingsInsetGroup>
    </div>
  )
}
