import { cn } from '@/lib/class-names'
import { useMiddleEllipsis } from '@/lib/use-middle-ellipsis'
import type { NativeChatNoticeFileParts } from './native-chat-notice-file-names'

/**
 * A notice naming one file stays on one line: only the name's slot loses its middle. Assistive tech reads
 * the whole sentence once; the measured line is hidden from it, so a resize never changes what is announced.
 */
export function NativeChatNoticeFileText({
  before,
  name,
  after
}: NativeChatNoticeFileParts): React.JSX.Element {
  const { ref, shown, fits } = useMiddleEllipsis<HTMLSpanElement>(name, { before, after })
  const text = before + name + after
  return (
    <>
      <span className="sr-only select-none">{text}</span>
      <span
        ref={ref}
        aria-hidden="true"
        title={shown === name ? undefined : text}
        className={cn('block', fits && 'whitespace-nowrap')}
      >
        {before + shown + after}
      </span>
    </>
  )
}
