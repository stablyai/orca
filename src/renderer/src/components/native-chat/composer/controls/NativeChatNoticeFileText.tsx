import { cn } from '@/lib/class-names'
import { useMiddleEllipsis } from '@/lib/use-middle-ellipsis'

/** A notice naming one file stays on one line: the name loses its middle and the words around it stay whole. */
export function NativeChatNoticeFileText({
  text,
  file
}: {
  text: string
  file: string
}): React.JSX.Element {
  const at = text.indexOf(file)
  const before = text.slice(0, at)
  const after = text.slice(at + file.length)
  const { ref, shown, fits } = useMiddleEllipsis<HTMLSpanElement>(file, { before, after })
  return (
    <span
      ref={ref}
      title={shown === file ? undefined : text}
      className={cn('block', fits && 'whitespace-nowrap')}
    >
      {before + shown + after}
    </span>
  )
}
