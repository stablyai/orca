// A narrow dialog shows the detail in place of the list, preserving the search and scroll position.
import { useId, useRef, useState } from 'react'
import { BotTemplatesToolbar } from './BotTemplatesToolbar'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { useCancelledDialogFocus } from '@/components/dismiss/use-cancelled-dialog-focus'
import { typingFocusTarget } from '@/components/languages/focus-return'
import { cn } from '@/lib/class-names'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useTranslate } from '@/i18n/use-translate'
import { useBots } from '@/lib/bot-catalog'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { NewBotDialog } from '../create/NewBotDialog'
import { openBotShareLink } from '../sharing/bot-share-receive-open'
import { templateProposal } from '#shared/bots/create/bot-proposal'
import type { BotTemplate, BotTemplateCategory } from '#shared/bots/create/bot-templates'
import { botTemplateBotName } from '#shared/bots/create/bot-template-text'
import { BotTemplateDetail } from './BotTemplateDetail'
import { searchBotTemplates } from './bot-template-search'
import { BotTemplatesEmpty } from './BotTemplatesEmpty'
import { BotTemplatesHeader } from './BotTemplatesHeader'
import { BotTemplatesList } from './BotTemplatesList'
import { useDetailInPlace } from './use-detail-in-place'
import { appStoreActions } from '@/store/actions'

type Creating = { template: BotTemplate | null; purpose?: string }

/** Mounted only while `activeModal` is 'bot-templates', so search, scroll and the in-place detail start fresh. */
export default function BotTemplatesDialog(): React.JSX.Element {
  const closeModal = appStoreActions.closeModal
  const { markCancelled, focusProps } = useCancelledDialogFocus(typingFocusTarget)
  const t = useTranslate()
  const asked = useAppStoreKey('modalData', (modalData) =>
    typeof modalData.templateId === 'string' ? modalData.templateId : null
  )
  const onBotMade = useAppStoreKey('modalData', (modalData) =>
    typeof modalData.onCreated === 'function' ? modalData.onCreated : null
  )
  const lastSelected = useAppStoreKey('botTemplateSelected')
  const remember = appStoreActions.selectBotTemplate
  const botNames = useBots().map((bot) => bot.name)
  const [picked, setPicked] = useState<string | null>(asked ?? lastSelected)
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<BotTemplateCategory | null>(null)
  const [creating, setCreating] = useState<Creating | null>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const { inPlace, setInPlace, narrow } = useDetailInPlace(contentRef)
  const searchRef = useRef<HTMLInputElement>(null)
  const listId = useId()
  const listRef = useRef<HTMLDivElement>(null)
  const rows = useRef(new Map<string, HTMLDivElement>())
  const invoker = useRef<HTMLElement | null>(null)

  const { matches, results } = searchBotTemplates(query, t)
  const groups = category ? matches.filter((group) => group.category === category) : matches
  const shown = groups.flatMap((group) => group.templates)
  const selected = shown.find((template) => template.id === picked) ?? shown[0] ?? null
  const updateFilter = (search: string, filter: BotTemplateCategory | null): void => {
    setQuery(search)
    setCategory(filter)
    setPicked(null)
    listRef.current?.scrollTo({ top: 0 })
  }
  const clearSearch = (): void => {
    updateFilter('', category)
    searchRef.current?.focus()
  }
  const backToList = (): void => {
    setInPlace(false)
    requestAnimationFrame(() => {
      const row = selected && rows.current.get(selected.id)
      ;(row ?? searchRef.current)?.focus({ preventScroll: true })
    })
  }

  const pick = (template: BotTemplate): void => {
    setPicked(template.id)
    remember(template.id)
  }
  const select = (template: BotTemplate): void => {
    pick(template)
    rows.current.get(template.id)?.scrollIntoView({ block: 'nearest' })
  }
  // Focus goes back to what opened New bot: the row, a Use button, Blank bot or the search, all still shown.
  const openNewBot = (next: Creating): void => {
    invoker.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setCreating(next)
  }
  const startFrom = (template: BotTemplate): void => openNewBot({ template })

  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (
      event.defaultPrevented ||
      isImeOwnedKeyboardEvent(event) ||
      !(event.target instanceof HTMLElement) ||
      !event.currentTarget.contains(event.target) ||
      (inPlace && narrow())
    ) {
      return
    }
    const typing = event.target === searchRef.current
    if (event.key === '/' && !typing) {
      event.preventDefault()
      searchRef.current?.focus()
      return
    }
    if (!selected || (!typing && event.target.role !== 'option')) {
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const at = shown.indexOf(selected) + (event.key === 'ArrowDown' ? 1 : -1)
      const next = shown[Math.max(0, Math.min(shown.length - 1, at))]
      if (next) {
        select(next)
        if (!typing) {
          rows.current.get(next.id)?.focus()
        }
      }
    } else if (event.key === 'Enter' || (!typing && event.key === ' ')) {
      event.preventDefault()
      if (narrow()) {
        setInPlace(true)
      } else {
        startFrom(selected)
      }
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) {
          markCancelled()
          closeModal()
        }
      }}
    >
      <DialogContent
        ref={contentRef}
        surface="opaque-panel"
        showCloseButton={false}
        aria-describedby={undefined}
        className="@container grid h-[min(780px,calc(100dvh-2rem))] w-[min(1080px,calc(100vw-2rem))] max-w-none grid-rows-[auto_minmax(0,1fr)] overflow-hidden sm:max-w-none"
        onCloseAutoFocus={focusProps.onCloseAutoFocus}
        onOpenAutoFocus={(event) => {
          focusProps.onOpenAutoFocus()
          event.preventDefault()
          searchRef.current?.focus()
          // Opened on a template (Cmd+J, or the last one shown): bring its row into view.
          if (selected) {
            rows.current.get(selected.id)?.scrollIntoView({ block: 'center' })
          }
        }}
        onEscapeKeyDown={(event) => {
          if (inPlace && narrow()) {
            event.preventDefault()
            backToList()
          } else if (query) {
            event.preventDefault()
            clearSearch()
          }
        }}
        onKeyDown={onKeyDown}
      >
        <BotTemplatesHeader
          inPlace={inPlace}
          searching={query !== ''}
          onBack={backToList}
          onFromLink={() => {
            closeModal()
            openBotShareLink(null)
          }}
          onBlank={() => openNewBot({ template: null })}
        />
        <div className="flex min-h-0">
          {/* Narrow toggles sit on wrappers without a display class, so the two never compete. */}
          <div className={cn('min-w-0 flex-1', inPlace && '@max-[56rem]:hidden')}>
            <div className="flex h-full flex-col">
              <BotTemplatesToolbar
                searchRef={searchRef}
                listId={listId}
                selectedId={selected?.id}
                query={query}
                category={category}
                updateFilter={updateFilter}
                clearSearch={clearSearch}
              />
              <div
                ref={listRef}
                className="min-h-0 flex-1 scroll-pt-9 scroll-pb-5 overflow-y-auto scrollbar-sleek mask-b-from-[calc(100%-1.25rem)]"
              >
                {shown.length === 0 ? (
                  <BotTemplatesEmpty
                    query={query}
                    onClear={clearSearch}
                    onBlank={() => openNewBot({ template: null, purpose: query.trim() })}
                  />
                ) : (
                  <BotTemplatesList
                    listId={listId}
                    groups={groups}
                    results={results}
                    selectedId={selected?.id}
                    rows={rows}
                    onSelect={(template) => {
                      pick(template)
                      if (narrow()) {
                        setInPlace(true)
                      }
                    }}
                    onUse={(template) => {
                      pick(template)
                      startFrom(template)
                    }}
                  />
                )}
              </div>
            </div>
          </div>
          {selected ? (
            <aside
              className={cn(
                'min-w-0 flex-1 @min-[56rem]:w-100 @min-[56rem]:flex-none @min-[56rem]:border-l @min-[56rem]:border-border',
                !inPlace && '@max-[56rem]:hidden'
              )}
            >
              <div className="flex h-full flex-col">
                <BotTemplateDetail
                  key={selected.id}
                  template={selected}
                  onUse={() => startFrom(selected)}
                />
              </div>
            </aside>
          ) : null}
        </div>
      </DialogContent>
      {/* A sibling, not a child, so its keys and Esc never reach the templates list under it. */}
      {creating ? (
        <NewBotDialog
          open
          onOpenChange={(next, made) => {
            if (made) {
              onBotMade?.(made)
            }
            if (!next) {
              setCreating(null)
            }
          }}
          proposal={
            creating.template
              ? templateProposal(creating.template, {
                  name: botTemplateBotName(creating.template, botNames, t)
                })
              : undefined
          }
          initialPurpose={creating.purpose}
          returnFocusTo={invoker}
          // New bot has opened the bot's page by now.
          onCreated={closeModal}
        />
      ) : null}
    </Dialog>
  )
}
