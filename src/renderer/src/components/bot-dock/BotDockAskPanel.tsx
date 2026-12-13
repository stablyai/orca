// What a waiting bot asks, opened under it in the Bot Dock: the question, one-click choices, and a
// way to open its chat in Orca. An approval's block keeps host colors, as any trust decision does.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { SecuritySurface } from '@/components/ui/security-surface'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { BotDockAsk, BotDockBot } from '../../../../shared/bots/bot-dock-snapshot'

/** An answer gets this long to close the ask before the dock offers it again. */
const ANSWER_TIMEOUT_MS = 10_000

/** The asks answered here, until that time is up: folding the card in between can't offer them again. */
export function useBotDockSentAsks(): [ReadonlySet<string>, (askId: string) => void] {
  const [sent, setSent] = useState<ReadonlySet<string>>(() => new Set())
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>())
  useEffect(() => {
    const pending = timers.current
    return () => pending.forEach(clearTimeout)
  }, [])
  const markSent = useCallback((askId: string) => {
    setSent((current) => new Set(current).add(askId))
    const timer = setTimeout(() => {
      timers.current.delete(timer)
      setSent((current) => {
        const next = new Set(current)
        next.delete(askId)
        return next
      })
    }, ANSWER_TIMEOUT_MS)
    timers.current.add(timer)
  }, [])
  return [sent, markSent]
}

/** Short choices sit side by side; a long one, one with a description, or more than three get a
 *  row each, so nothing is cut short. */
function choicesFitInline(ask: BotDockAsk): boolean {
  return (
    ask.options.length <= 3 &&
    ask.options.every((option) => option.label.length <= 16 && !option.description)
  )
}

export function BotDockAskPanel({
  bot,
  ask,
  sending,
  onSent
}: {
  bot: BotDockBot
  ask: BotDockAsk
  sending: boolean
  onSent: (askId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const answer = (optionId: string): void => {
    onSent(ask.id)
    void window.api.botDock?.answer?.({ hostId: bot.hostId, id: bot.id, askId: ask.id, optionId })
  }
  const openInOrca = (): void => {
    void window.api.botDock?.openBot({ hostId: bot.hostId, id: bot.id, askId: ask.id })
  }
  // A long question shows four lines and opens in place; the card grows, and scrolls past the screen.
  const textRef = useRef<HTMLParagraphElement | null>(null)
  const [full, setFull] = useState(false)
  const [cut, setCut] = useState(false)
  useLayoutEffect(() => {
    const node = textRef.current
    if (!node || full) {
      return
    }
    const measure = (): void => setCut(node.scrollHeight > node.clientHeight + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [ask.text, full])
  const approval = ask.kind === 'approval'
  const body = (
    // The whole width under the bot's row, read left to right whichever edge the dock is on.
    <div
      className={cn(
        'flex flex-col gap-1.5 px-1 pb-0.5 text-left',
        // Its own colors, so a plugin theme can't restyle a trust decision.
        approval && 'rounded-lg bg-popover py-1 text-popover-foreground'
      )}
    >
      <div>
        <p
          ref={textRef}
          className={cn(
            'text-xs leading-4 whitespace-pre-line [overflow-wrap:anywhere]',
            !full && 'line-clamp-4'
          )}
        >
          {ask.text}
        </p>
        {cut || full ? (
          <button
            type="button"
            aria-expanded={full}
            className="mt-0.5 rounded-sm text-2xs font-medium text-muted-foreground hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => setFull(!full)}
          >
            {full
              ? t('components.native-chat.eventRow.showLess', 'Show less')
              : t('components.native-chat.eventRow.showMore', 'Show more')}
          </button>
        ) : null}
      </div>
      {ask.detail ? (
        <p className="line-clamp-2 font-mono text-2xs text-muted-foreground [overflow-wrap:anywhere]">
          {ask.detail}
        </p>
      ) : null}
      {!ask.oneClick ? null : choicesFitInline(ask) ? (
        <div className="flex flex-wrap gap-1">
          {ask.options.map((option) => (
            <Button
              key={option.id}
              type="button"
              size="xs"
              variant="outline"
              disabled={sending}
              onClick={() => answer(option.id)}
            >
              {option.label}
            </Button>
          ))}
        </div>
      ) : (
        <div className="flex flex-col gap-1">
          {ask.options.map((option) => (
            <button
              key={option.id}
              type="button"
              disabled={sending}
              onClick={() => answer(option.id)}
              className="flex w-full flex-col rounded-lg border border-border bg-popover px-2 py-1.5 text-left outline-none hover:bg-accent hover:text-accent-foreground hover:[--muted-foreground:var(--accent-foreground)] focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
            >
              {/* In full: two choices may differ only at the end. */}
              <span className="text-xs leading-4 font-medium [overflow-wrap:anywhere]">
                {option.label}
              </span>
              {option.description ? (
                <span className="line-clamp-2 text-2xs leading-4 text-muted-foreground [overflow-wrap:anywhere]">
                  {option.description}
                </span>
              ) : null}
            </button>
          ))}
        </div>
      )}
      {/* A typed answer, or anything the dock can't take in one click, goes to the bot in Orca. */}
      <div className="flex min-h-5 items-center justify-between gap-2">
        <span className="text-2xs text-muted-foreground">
          {sending ? t('components.botDock.sending', 'Sending…') : null}
        </span>
        <Button
          type="button"
          size="xs-compact"
          variant={ask.oneClick ? 'ghost' : 'outline'}
          onClick={openInOrca}
        >
          {t('components.botDock.openInOrca', 'Open in Orca')}
        </Button>
      </div>
    </div>
  )
  return approval ? <SecuritySurface>{body}</SecuritySurface> : body
}
