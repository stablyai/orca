import { useEffect, useState } from 'react'
import { NativeChatUserBubble } from '@/components/native-chat/messages/rows/NativeChatUserBubble'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

const BAR = 'block max-w-full rounded bg-muted-foreground/15'

const EXCHANGES = [
  {
    ask: ['w-52'],
    name: 'w-16',
    status: 'w-24',
    answer: ['w-[92%]', 'w-[46%]']
  },
  {
    ask: ['w-72', 'w-32'],
    name: 'w-20',
    status: 'w-20',
    answer: ['w-[88%]', 'w-[58%]']
  }
] as const

export function BotGroupTranscriptLoading(): React.JSX.Element {
  // Keep these as direct children so the transcript spaces them like loaded exchanges.
  return (
    <>
      {EXCHANGES.map((exchange) => (
        <div
          key={exchange.name}
          aria-hidden="true"
          // Why: keep fast reads quiet in both motion modes; reduced motion skips the fade.
          className="space-y-5 animate-in fade-in-0 fill-mode-backwards delay-150 motion-reduce:[--tw-animation-duration:0ms]"
        >
          <div className="flex flex-col items-end gap-0.5">
            <NativeChatUserBubble>
              {exchange.ask.map((width) => (
                <div key={width} className="flex h-[1lh] items-center">
                  <span className={cn(BAR, 'h-2.5', width)} />
                </div>
              ))}
            </NativeChatUserBubble>
            {/* Reserve the real row's hover actions. */}
            <div className="h-6" />
          </div>
          <div className="space-y-4">
            <div className="flex min-h-8 items-center gap-2 border-b border-border">
              <div className="flex min-h-8 min-w-0 flex-1 items-center gap-1">
                <span className={cn(BAR, 'mr-1 size-6 shrink-0 rounded-md')} />
                <span className={cn(BAR, 'mr-1 h-2.5 shrink-0', exchange.name)} />
                <span className={cn(BAR, 'h-2.5 min-w-0', exchange.status)} />
              </div>
              <span className="grid size-6 shrink-0 place-items-center">
                <span className={cn(BAR, 'size-3.5')} />
              </span>
            </div>
            <div className="text-sm">
              {exchange.answer.map((width) => (
                <div key={width} className="flex h-[1lh] items-center">
                  <span className={cn(BAR, 'h-2.5', width)} />
                </div>
              ))}
              {/* Reserve the reply's copy, scroll, and timestamp row. */}
              <div className="mt-1 h-6" />
            </div>
          </div>
        </div>
      ))}
    </>
  )
}

export function BotGroupTranscriptLoadingStatus({
  loading
}: {
  loading: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!loading) {
      return
    }
    const timer = window.setTimeout(() => setSlow(true), 400)
    return () => {
      window.clearTimeout(timer)
      setSlow(false)
    }
  }, [loading])
  return (
    <span role="status" aria-live="polite" aria-atomic="true" className="sr-only">
      {loading && slow ? t('bots.groups.loadingGroup', 'Loading group…') : ''}
    </span>
  )
}
