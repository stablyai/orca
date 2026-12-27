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
        'flex h-5 items-center gap-1 text-xs font-medium whitespace-nowrap text-muted-foreground',
        className
      )}
    >
      {glyph}
      {words}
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
