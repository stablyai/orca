import type { ReactNode } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { ThreadMark } from './thread-mark'
import { threadMarkWords } from './thread-mark-words'
import { ThreadMarkGlyph } from './ThreadMarkGlyph'

/** What a row's corner says in place of its time. The row's label reads it out. */
export function ThreadRowState({
  glyph,
  words,
  className
}: {
  glyph: ReactNode
  words?: string
  className?: string
}): React.JSX.Element {
  return (
    <span
      aria-hidden
      className={cn(
        'flex h-5 min-w-0 items-center gap-1 text-xs font-medium text-muted-foreground',
        className
      )}
    >
      <span className="flex shrink-0 items-center">{glyph}</span>
      {/* Beside a title in a narrow sidebar, the title needs the room more. */}
      {words ? <span className="truncate @max-[11rem]/thread-title:hidden">{words}</span> : null}
    </span>
  )
}

export function ThreadMarkState({
  mark,
  worded
}: {
  mark: ThreadMark
  worded: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [words, className] = (worded && threadMarkWords(mark, t)) || []
  return (
    <ThreadRowState glyph={<ThreadMarkGlyph mark={mark} />} words={words} className={className} />
  )
}
