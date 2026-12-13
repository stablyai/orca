// The Bots page on the app rail: every bot side by side, the ones that need the owner first, each with
// what it waits on and what it has running joined under it; quiet bots fold into one card at the end.
// A question or an item opens in a panel on the right, so answering it doesn't leave the page.
import { useEffect, useMemo, useRef, useState } from 'react'
import { Search } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { RailPageSearch } from '@/components/rail-page/RailPageSearch'
import { RailPageToolbar, RailPageViews } from '@/components/rail-page/RailPageToolbar'
import { RailPage } from '@/components/rail-page/RailPage'
import { RailPageHeader } from '@/components/rail-page/RailPageHeader'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useLatestHandler } from '@/lib/use-latest-handler'
import type { Bot } from '../../../../shared/bot-types'
import { appStoreActions } from '@/store/actions'
import { BotAvatar } from '../bots/BotAvatar'
import { openBotFromSidebar } from '../bots/BotRow'
import { useBotSidebarFacts } from '../bots/use-bot-sidebar-facts'
import { BotViewColumn, botViewKey, type BotViewCounts, type BotViewFact } from './BotViewColumn'
import { botViewGroups } from './bot-view-groups'
import {
  BotViewSelectContext,
  BotViewShowsDevicesContext,
  botViewSessionKey,
  useBotViewHomeOpener,
  type BotViewSelection
} from './bot-view-selection'
import { BotViewSidePanel } from './BotViewSidePanel'

/** A quiet bot opens its Home chat on the right, so asking it something new takes one click. */
function QuietRow({ bot, paused }: { bot: Bot; paused: boolean }): React.JSX.Element {
  const t = useTranslate()
  const home = useBotViewHomeOpener(bot, t('components.botView.homeChat', 'Home Chat'), () =>
    openBotFromSidebar(bot, () => {})
  )
  return (
    <button
      type="button"
      aria-pressed={home.selected || undefined}
      onClick={home.open}
      className={cn(
        'flex min-w-0 items-center gap-2 rounded-lg px-1.5 py-1 text-left hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        home.selected && 'bg-accent text-accent-foreground'
      )}
    >
      <BotAvatar bot={bot} className="size-6 rounded-md" />
      <span className="min-w-0 flex-1 truncate text-[13px]">{bot.name}</span>
      <span className="shrink-0 text-2xs text-muted-foreground">
        {paused ? t('bots.row.paused', 'Paused') : t('bots.row.idle', 'Idle')}
      </span>
    </button>
  )
}

function QuietColumn({ facts }: { facts: readonly BotViewFact[] }): React.JSX.Element {
  const t = useTranslate()
  return (
    <section
      className="flex w-[300px] shrink-0 flex-col gap-1 rounded-xl border border-dashed border-border bg-card/60 p-2"
      aria-label={t('components.botView.quiet', 'Quiet')}
    >
      <h2 className="px-1 pb-1 text-xs font-medium text-muted-foreground">
        {t('components.botView.quietCount', 'Quiet · {{count}}', { count: facts.length })}
      </h2>
      {facts.map(({ bot, paused }) => (
        <QuietRow key={botViewKey(bot)} bot={bot} paused={paused} />
      ))}
    </section>
  )
}

/** Esc closes the right panel, then leaves the page, unless a field has the keyboard. */
function useEscapeCloses(onEscape: () => void): void {
  const close = useLatestHandler(onEscape)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) {
        return
      }
      const target = event.target
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return
      }
      event.preventDefault()
      close()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [close])
}

type BotViewFilter = 'all' | 'needs' | 'running'

/** Typed in the search box: a bot whose name holds it. */
function nameMatches(fact: BotViewFact, query: string): boolean {
  const words = query.trim().toLocaleLowerCase()
  return words === '' || fact.bot.name.toLocaleLowerCase().includes(words)
}

/** Puts the keyboard in the open panel's message box, once the panel has drawn. */
function focusComposer(): void {
  requestAnimationFrame(() =>
    requestAnimationFrame(() =>
      document.querySelector<HTMLTextAreaElement>('[data-bot-view-composer]')?.focus()
    )
  )
}

export default function BotsPage(): React.JSX.Element {
  const t = useTranslate()
  const [selected, setSelected] = useState<BotViewSelection | null>(null)
  const closePanel = useLatestHandler((): void => setSelected(null))
  useEscapeCloses(() => (selected ? setSelected(null) : appStoreActions.closeBotsPage()))
  const { savedFacts } = useBotSidebarFacts()
  const { active, unread, quiet } = useMemo(() => botViewGroups(savedFacts), [savedFacts])
  const [counts, setCounts] = useState<BotViewCounts>(() => new Map())
  const [filter, setFilter] = useState<BotViewFilter>('all')
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  // The totals add up the cards on the page, so a bot that both asks and works counts in both.
  let needs = 0
  let running = 0
  let progress = 0
  for (const count of counts.values()) {
    needs += count.needs
    running += count.running
    progress += count.progress
  }
  const countOf = (fact: BotViewFact) => counts.get(botViewKey(fact.bot))
  const asks = (fact: BotViewFact): boolean =>
    fact.sortSignal === 'attention' || (countOf(fact)?.needs ?? 0) > 0
  const works = (fact: BotViewFact): boolean =>
    fact.sortSignal === 'working' ||
    (countOf(fact)?.running ?? 0) > 0 ||
    (countOf(fact)?.progress ?? 0) > 0
  const shownActive = (fact: BotViewFact): boolean =>
    nameMatches(fact, query) &&
    (filter === 'all' || (filter === 'needs' ? asks(fact) : works(fact)))
  const shownUnread = filter === 'all' ? unread.filter((fact) => nameMatches(fact, query)) : []
  const shownQuiet = filter === 'all' ? quiet.filter((fact) => nameMatches(fact, query)) : []
  const nothingShown =
    !active.some(shownActive) && shownUnread.length === 0 && shownQuiet.length === 0
  // Every ask the page can answer on its right, bot by bot in the page's order: the panel steps
  // through them, and an answer moves on to the next.
  const waiting = active.flatMap((fact) => countOf(fact)?.waiting ?? [])
  const advance = useLatestHandler((answeredKey: string, closeIfNone: boolean): void => {
    const index = waiting.findIndex((selection) => selection.key === answeredKey)
    const ordered =
      index === -1 ? waiting : [...waiting.slice(index + 1), ...waiting.slice(0, index)]
    const next = ordered.find((selection) => selection.key !== answeredKey)
    if (next) {
      setSelected(next)
    } else if (closeIfNone) {
      setSelected(null)
    }
  })
  // Enter in the search box: the first bot it finds opens its Home chat, ready for a new ask.
  const askFirstMatch = (): void => {
    const first = [...active.filter(shownActive), ...shownUnread, ...shownQuiet][0]
    if (!first) {
      return
    }
    const { bot } = first
    setQuery('')
    if (!bot.chatSessionId) {
      openBotFromSidebar(bot, () => {})
      return
    }
    setSelected({
      kind: 'session',
      key: botViewSessionKey(bot, bot.chatSessionId),
      bot,
      sessionId: bot.chatSessionId,
      place: t('components.botView.homeChat', 'Home Chat'),
      openInBot: () => openBotFromSidebar(bot, () => {})
    })
    focusComposer()
  }
  const searchLabel = t('components.botView.search', 'Find a bot to ask')
  const spansDevices = new Set(savedFacts.map((fact) => fact.bot.hostId)).size > 1
  return (
    <RailPage as="main" tabIndex={-1} className="outline-none">
      <RailPageHeader title={t('components.botView.title', 'Bots')} count={savedFacts.length} />
      <RailPageToolbar
        start={
          <RailPageViews<BotViewFilter>
            label={t('components.botView.show', 'Show')}
            hideCountsWhenNarrow
            value={filter}
            onValueChange={setFilter}
            items={[
              {
                value: 'all',
                label: t('components.botView.filterAll', 'All'),
                count: savedFacts.length
              },
              {
                value: 'needs',
                label: t('components.botView.needsYou', 'Needs you'),
                count: active.filter(asks).length
              },
              {
                value: 'running',
                label: t('components.botView.working', 'Working'),
                count: active.filter(works).length
              }
            ]}
          />
        }
        end={
          <RailPageSearch inputRef={searchRef} hasValue={query !== ''}>
            <div className="relative w-full">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                ref={searchRef}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    askFirstMatch()
                  }
                }}
                placeholder={searchLabel}
                aria-label={searchLabel}
                title={t(
                  'components.botView.searchHint',
                  'Type a name, then Enter to message that bot'
                )}
                density="compact"
                surface="background"
                inset="leadingIcon"
                adornment={query === '' ? 'shortcut' : 'none'}
              />
            </div>
          </RailPageSearch>
        }
      />
      <div className="flex min-h-0 flex-1">
        <BotViewSelectContext value={{ selectedKey: selected?.key ?? null, select: setSelected }}>
          <BotViewShowsDevicesContext value={spansDevices}>
            <div className="relative min-w-0 flex-1">
              <div className="scrollbar-sleek absolute inset-0 overflow-auto bg-[radial-gradient(var(--border)_1px,transparent_1px)] [background-size:18px_18px]">
                {savedFacts.length === 0 ? (
                  <p className="px-6 py-10 text-sm text-muted-foreground">
                    {t('components.botView.empty', 'No bots yet. Make one from the Bots section.')}
                  </p>
                ) : (
                  <div className="flex flex-wrap items-start justify-center gap-6 px-6 pt-5 pb-20">
                    {/* Every working bot stays mounted, filtered or not, so the totals and the
                      Waiting order keep counting what it holds. */}
                    {active.map((fact) => (
                      <BotViewColumn
                        key={botViewKey(fact.bot)}
                        fact={fact}
                        reportCounts={setCounts}
                        needsOnly={filter === 'needs'}
                        hidden={!shownActive(fact)}
                      />
                    ))}
                    {shownUnread.map((fact) => (
                      <BotViewColumn
                        key={botViewKey(fact.bot)}
                        fact={fact}
                        reportCounts={setCounts}
                      />
                    ))}
                    {shownQuiet.length > 0 ? <QuietColumn facts={shownQuiet} /> : null}
                    {nothingShown ? (
                      <p className="w-full py-10 text-center text-sm text-muted-foreground">
                        {query.trim() !== ''
                          ? t('components.botView.noMatch', 'No bot matches “{{query}}”.', {
                              query: query.trim()
                            })
                          : filter === 'needs'
                            ? t('components.botView.nothingWaits', 'Nothing waits on you.')
                            : t('components.botView.nothingWorking', 'No bot is working.')}
                      </p>
                    ) : null}
                  </div>
                )}
              </div>
              <div className="pointer-events-none absolute bottom-4 left-4 flex items-center gap-3 rounded-xl border border-border bg-popover px-3 py-1.5 text-xs shadow-xs">
                <span className={running > 0 ? 'text-agent-working' : 'text-muted-foreground'}>
                  {t('components.botView.runningCount', '{{count}} running', { count: running })}
                </span>
                <span className={needs > 0 ? 'text-status-warning-text' : 'text-muted-foreground'}>
                  {t('components.botView.needCount', '{{count}} need you', {
                    count: needs,
                    defaultValue_one: '{{count}} needs you'
                  })}
                </span>
                {progress > 0 ? (
                  <span className="text-muted-foreground">
                    {t('components.botView.inProgressCount', '{{count}} in progress', {
                      count: progress
                    })}
                  </span>
                ) : null}
                <span className="text-muted-foreground">
                  {t('components.botView.botCount', '{{count}} bots', {
                    count: savedFacts.length,
                    defaultValue_one: '{{count}} bot'
                  })}
                </span>
              </div>
            </div>
          </BotViewShowsDevicesContext>
        </BotViewSelectContext>
        {selected ? (
          <BotViewSidePanel
            key={selected.key}
            selection={selected}
            waiting={waiting}
            onSelect={setSelected}
            onAnswered={advance}
            onClose={closePanel}
          />
        ) : null}
      </div>
    </RailPage>
  )
}
