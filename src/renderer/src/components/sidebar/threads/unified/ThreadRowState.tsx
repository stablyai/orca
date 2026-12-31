import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { ThreadMark } from './thread-mark'
import { threadMarkWords } from './thread-mark-words'
import { ThreadMarkGlyph } from './ThreadMarkGlyph'

/** What a row's corner says in place of its time. The row's label reads it out. */
export function ThreadMarkState({ mark }: { mark: ThreadMark }): React.JSX.Element {
  const t = useTranslate()
  const [words, className] = threadMarkWords(mark, t) ?? []
  return (
    <span
      aria-hidden
      className={cn(
        'flex h-5 min-w-0 items-center gap-1 text-xs font-medium text-muted-foreground',
        className
      )}
    >
      <span className="flex shrink-0 items-center">
        <ThreadMarkGlyph mark={mark} quiet />
      </span>
      {/* Keep alerts beside a narrow project name. The spinner can stand on its own. */}
      {words ? (
        <span
          className={cn(
            'truncate @max-[11rem]/thread-title:hidden',
            mark === 'working' && '@max-[11rem]/thread-project:hidden'
          )}
        >
          {words}
        </span>
      ) : null}
    </span>
  )
}
