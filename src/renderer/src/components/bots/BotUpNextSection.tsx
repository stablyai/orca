import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { LoaderCircle, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useLatestHandler } from '@/lib/use-latest-handler'
import type { Bot } from '../../../../shared/bot-types'
import {
  lookedDay,
  SUGGESTION_LIMITS,
  type BotUpNext,
  type Suggestion,
  type UpNextState
} from '../../../../shared/bots/bot-look-around'
import { BotPanelSection } from './BotPanelSection'
import { UpNextLine, UpNextRow } from './BotUpNextRow'
import { useBotPanelFold } from './use-bot-panel-fold'
import { dismissSuggestion, lookNow, startSuggestion } from './bot-up-next-actions'
import {
  dismissalsToSend,
  settledStillListed,
  withSuggestionLine,
  type SuggestionLine,
  type SuggestionLines
} from './bot-up-next-lines'
import { BotLookSteps } from './BotLookSteps'
import { markBotUpNextSeen } from '@/lib/bot-up-next-unseen'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { cn } from '@/lib/class-names'
import { useBotUpNextReveal } from './bot-up-next-reveal'

const LOOKED_TIME = { hour: 'numeric', minute: '2-digit' } as const
const LOOKED_DATE = { month: 'short', day: 'numeric' } as const

/** "Looked 4:12 PM" today, "Looked yesterday 4:12 PM", then "Looked Oct 29". */
export function lookedText(at: number, now = Date.now()): string {
  const day = lookedDay(at, now)
  if (day === 'earlier') {
    return translate('bots.upNext.looked', 'Looked {{time}}', {
      time: uiDateTimeFormat(LOOKED_DATE).format(at)
    })
  }
  const time = uiDateTimeFormat(LOOKED_TIME).format(at)
  return day === 'today'
    ? translate('bots.upNext.looked', 'Looked {{time}}', { time })
    : translate('bots.upNext.lookedYesterday', 'Looked yesterday {{time}}', { time })
}

/** Looking from the click on, before the host's next Activity says the look is running. */
export function useLooking(
  bot: Bot,
  state: UpNextState
): { looking: boolean; lookNowClicked: () => void } {
  const [askedAt, setAskedAt] = useState<number | null>(null)
  if (askedAt !== null && state.running) {
    setAskedAt(null)
  }
  const starting = askedAt !== null && !state.running && (state.lastLookedAt ?? 0) < askedAt
  return {
    looking: state.running || starting,
    lookNowClicked: () => {
      setAskedAt(Date.now())
      void lookNow(bot).then((started) => {
        if (!started) {
          setAskedAt(null)
        }
      })
    }
  }
}

/** What the owner had seen when this panel opened; the list is marked seen only while shown. */
function useSeenWhenOpened(bot: Bot, upNext: BotUpNext, shown: boolean): number {
  const { state, items } = upNext
  const [seenWhenOpened] = useState(state.seenAt)
  const hostUnseen = items.some((item) => item.createdAt > state.seenAt)
  const { hostId, id } = bot
  useEffect(() => {
    if (hostUnseen && shown) {
      void markBotUpNextSeen({ hostId, id })
    }
  }, [hostId, id, hostUnseen, items, shown])
  return seenWhenOpened
}

/** The header's Look now: a spinner while looking (it opens the steps when there are some), else a
 *  refresh shown on hover or focus whose tooltip says when it last looked. */
function UpNextLookButton({
  looking,
  stepsOpen,
  onToggleSteps,
  lastLookedAt,
  onLookNow
}: {
  looking: boolean
  stepsOpen: boolean
  onToggleSteps: (() => void) | null
  lastLookedAt: number | undefined
  onLookNow: () => void
}): React.JSX.Element {
  const t = useTranslate()
  if (looking) {
    return (
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={t('bots.upNext.lookingShort', 'Looking around')}
        aria-expanded={onToggleSteps ? stepsOpen : undefined}
        aria-disabled={onToggleSteps ? undefined : true}
        onClick={onToggleSteps ?? undefined}
      >
        <LoaderCircle className="animate-spin" />
      </Button>
    )
  }
  const label = t('bots.upNext.lookNow', 'Look now')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-xs" aria-label={label} onClick={onLookNow}>
          <RefreshCw />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {label}
        {lastLookedAt ? (
          <span className="block text-muted-foreground">{lookedText(lastLookedAt)}</span>
        ) : null}
      </TooltipContent>
    </Tooltip>
  )
}

const NONE_SENT: ReadonlySet<string> = new Set()
/** Without hover nothing says the owner left the section, so the lines go on a timer. */
const LINES_WITHOUT_HOVER_MS = 8_000

/** Suggestions in a bot's Activity list: what its last look suggests; nothing without any. */
export function BotUpNextSection({
  bot,
  upNext,
  hidden = false
}: {
  bot: Bot
  upNext: BotUpNext
  /** An item filter is on: not shown, and what it knows of this visit is kept. */
  hidden?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const { state, items } = upNext
  const { looking, lookNowClicked } = useLooking(bot, state)
  const [stepsOpen, setStepsOpen] = useState(false)
  const runSessionId = state.running ? state.runSessionId : undefined
  // A reveal lists them all, and they stay listed after its flash.
  const [expanded, setExpanded] = useState(false)
  const glowing = useBotUpNextReveal(bot.id, () => setExpanded(true))
  const fold = useBotPanelFold(bot.id, 'suggestions')
  // A reveal shows them even when folded; folded, they stay unseen until opened (the sidebar doesn't count them).
  const open = fold.open || glowing
  const seenWhenOpened = useSeenWhenOpened(bot, upNext, open && !hidden)
  const offline = useBotHostOffline(bot.hostId)
  const [lines, setLines] = useState<SuggestionLines | null>(null)
  // Gone from here until the host's list drops them; then forgotten, so they never outgrow that list.
  const [settled, setSettled] = useState(NONE_SENT)
  const sent = settledStillListed(settled, items)
  if (sent !== settled) {
    setSettled(sent)
  }
  const rowsRef = useRef<HTMLDivElement>(null)
  const sectionRef = useRef<HTMLElement>(null)
  useEffect(() => {
    if (glowing) {
      sectionRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    }
  }, [glowing])
  // The host did not take a Start or Dismiss: the suggestion is listed again, to try again.
  const restore = (id: string): void => {
    setLines((current) => withSuggestionLine(current, [], id, null))
    setSettled((ids) => new Set([...ids].filter((kept) => kept !== id)))
  }
  // Offline, a dismissal waits for the host; unmounting then drops it and the suggestion stays listed.
  const settle = useLatestHandler((): void => {
    if (!lines || offline) {
      return
    }
    dismissalsToSend(lines).forEach(
      (id) => void dismissSuggestion(bot, id).then((taken) => taken || restore(id))
    )
    setSettled((ids) => new Set([...ids, ...lines.kinds.keys()]))
    setLines(null)
  })
  // The lines go once neither the pointer nor keyboard focus is in the section, header included.
  const leave = useLatestHandler((to: EventTarget | null): void => {
    const section = sectionRef.current
    const inSection =
      section !== null &&
      ((to instanceof Node && section.contains(to)) ||
        section.matches(':hover, :has(:focus-visible)'))
    if (!inSection) {
      settle()
    }
  })
  // The panel closing, or another bot's, sends them at once.
  useEffect(() => settle, [settle])
  useEffect(() => {
    if (!lines || window.matchMedia('(hover: hover)').matches) {
      return
    }
    // Keyboard focus in the section keeps Undo; the lines then go as it leaves.
    const timer = setTimeout(
      () => sectionRef.current?.matches(':has(:focus-visible)') || settle(),
      LINES_WITHOUT_HOVER_MS
    )
    return () => clearTimeout(timer)
  }, [lines, settle])

  const listed = items.filter((item) => !sent.has(item.id))
  const list = lines?.list ?? listed
  if (hidden || list.length === 0) {
    return null
  }
  const isNew = (item: Suggestion): boolean =>
    item.createdAt > seenWhenOpened && !lines?.kinds.has(item.id)
  const more = list.length - SUGGESTION_LIMITS.shown
  const moreNew = expanded ? 0 : list.slice(SUGGESTION_LIMITS.shown).filter(isNew).length
  const newCount = list.filter(isNew).length
  // The row's line, then keyboard focus: Undo after Dismiss, the row again after Undo.
  const setLine = (id: string, kind: SuggestionLine | null): void => {
    flushSync(() => setLines((current) => withSuggestionLine(current, listed, id, kind)))
    rowsRef.current
      ?.querySelector<HTMLElement>(`[data-suggestion="${CSS.escape(id)}"] button`)
      ?.focus()
  }
  const lookButton = (
    <UpNextLookButton
      looking={looking}
      stepsOpen={stepsOpen && open}
      onToggleSteps={
        runSessionId
          ? () => {
              // The steps show under the header, so opening them opens a folded section.
              const next = !(stepsOpen && open)
              setStepsOpen(next)
              if (next && !open) {
                fold.onOpenChange(true)
              }
            }
          : null
      }
      lastLookedAt={state.lastLookedAt}
      onLookNow={lookNowClicked}
    />
  )
  return (
    <BotPanelSection
      ref={sectionRef}
      className={cn('rounded-lg', glowing && 'native-chat-composer-glow')}
      onPointerLeave={() => leave(null)}
      // A window losing focus is not the owner leaving the section.
      onBlur={(event) => document.hasFocus() && leave(event.relatedTarget)}
      title={t('bots.upNext.title', 'Suggestions')}
      fold={{ open, onOpenChange: fold.onOpenChange }}
      // Folded, nothing else says what it hides.
      summary={
        open ? null : (
          <>
            {list.length - (lines?.kinds.size ?? 0)}
            {newCount > 0 ? (
              <span className="text-foreground">
                {' · '}
                {t('bots.upNext.newCount', '{{count}} new', { count: newCount })}
              </span>
            ) : null}
          </>
        )
      }
      actions={looking ? null : lookButton}
      live={looking ? lookButton : null}
    >
      {runSessionId && stepsOpen ? <BotLookSteps bot={bot} sessionId={runSessionId} /> : null}
      <div ref={rowsRef} className="flex flex-col">
        {(expanded ? list : list.slice(0, SUGGESTION_LIMITS.shown)).map((item) => {
          const kind = lines?.kinds.get(item.id)
          return kind ? (
            <UpNextLine
              key={item.id}
              item={item}
              kind={kind}
              onUndo={() => setLine(item.id, null)}
            />
          ) : (
            <UpNextRow
              key={item.id}
              bot={bot}
              item={item}
              unseen={isNew(item)}
              offline={offline}
              onStart={() => {
                setLine(item.id, 'drafted')
                void startSuggestion(bot, item.id).then((taken) => taken || restore(item.id))
                // Started from the keyboard, focus goes to the message box and the line with it.
                leave(null)
              }}
              onDismiss={() => setLine(item.id, 'dismissed')}
            />
          )
        })}
        {more > 0 ? (
          <button
            type="button"
            aria-expanded={expanded}
            className="rounded-sm py-1 pr-2 pl-8 text-left text-xs leading-4 text-muted-foreground hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? (
              t('bots.upNext.showFewer', 'Show fewer')
            ) : (
              <>
                {t('bots.upNext.showMore', 'Show {{count}} more', { count: more })}
                {moreNew > 0 ? (
                  <span className="text-foreground">
                    {' · '}
                    {t('bots.upNext.newCount', '{{count}} new', { count: moreNew })}
                  </span>
                ) : null}
              </>
            )}
          </button>
        ) : null}
      </div>
    </BotPanelSection>
  )
}
