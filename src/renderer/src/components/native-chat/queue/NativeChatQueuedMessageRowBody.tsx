import { useId, useState, type ReactNode } from 'react'
import { cn } from '@/lib/class-names'
import { QueuedMessageImageCount } from './NativeChatQueuedMessageImageCount'
import {
  NativeChatReplyQuoteChip,
  nativeChatReplySummaryOmits
} from '../composer/reply/NativeChatReplyQuoteChip'
import { nativeChatReplyQuoteOf } from '@/store/native-chat/replies/native-chat-reply-quote'
import { useNativeChatClippedLine } from './use-native-chat-clipped-line'
import {
  QUEUED_ROW_INSET_VAR,
  QUEUED_ROW_TARGET,
  QueuedMessageRowTools,
  queuedRowToolsStyle
} from './NativeChatQueuedMessageRowTools'
import { QueuedMessageFullText } from './NativeChatQueuedMessageFullText'
import { QueuedMessageExpandToggle } from './NativeChatQueuedMessageExpandToggle'

export function NativeChatQueuedMessageRowBody({
  text,
  leading,
  sender,
  caption,
  images,
  busy,
  deleting,
  editDisabled,
  extraTool,
  onEdit,
  onDelete,
  action,
  previewMarkdownQuote
}: {
  text: string
  leading: ReactNode
  sender?: ReactNode
  caption?: ReactNode
  images?: React.ComponentProps<typeof QueuedMessageImageCount>['images']
  busy: boolean
  deleting: boolean
  editDisabled: boolean
  extraTool?: ReactNode
  onEdit?: () => void
  onDelete: () => void
  action: ReactNode
  previewMarkdownQuote?: boolean
}): React.JSX.Element {
  const replyQuote = nativeChatReplyQuoteOf(text)
  const quote =
    previewMarkdownQuote && !replyQuote ? text.match(/^(?:>[^\n]*\n?)+/)?.[0] : undefined
  const rest = quote && text.slice(quote.length).trim()
  const excerpt = rest && quote?.replace(/^>\s?/gm, '').trim()
  const line = replyQuote ? replyQuote.rest.trim() : rest || text
  const toolCount = extraTool && onEdit ? 3 : extraTool || onEdit ? 2 : 1
  const [expanded, setExpanded] = useState(false)
  const [clipped, measureLine] = useNativeChatClippedLine(false)
  const [quoteClipped, measureQuote] = useNativeChatClippedLine(false)
  const textId = useId()
  return (
    <div className={cn('flex gap-1', expanded ? 'items-start' : 'items-center')}>
      {leading}
      <div
        className={cn(
          'min-w-0 flex-1',
          // The line fades out under the revealed tools; shown while acting, so a pressed tool never vanishes.
          expanded
            ? '[padding-right:var(--queued-tools-width)]'
            : busy
              ? '[mask-image:var(--queued-tools-mask)]'
              : 'group-hover/queued:[mask-image:var(--queued-tools-mask)] group-has-[:focus-visible]/queued:[mask-image:var(--queued-tools-mask)] [@media(hover:none)]:group-focus-within/queued:[mask-image:var(--queued-tools-mask)]'
        )}
        style={queuedRowToolsStyle(toolCount)}
      >
        {sender}
        {expanded ? (
          <QueuedMessageFullText id={textId} text={excerpt ? text : line} quote={replyQuote} />
        ) : (
          <>
            {line ? (
              <p ref={measureLine} className="truncate text-sm text-foreground" title={line}>
                {line}
              </p>
            ) : null}
            {excerpt ? (
              <p className="truncate text-xs text-muted-foreground" title={excerpt}>
                {excerpt}
              </p>
            ) : null}
            {replyQuote ? (
              <NativeChatReplyQuoteChip
                quote={replyQuote}
                className="mb-0"
                measureExcerpt={measureQuote}
              />
            ) : null}
          </>
        )}
        {caption}
      </div>
      {/* Each glyph's own box spacing (an icon button's 5px, the image count's padding) sets the even
            rhythm. A 1px seam separates every target, the hover-revealed tools included: at a fractional x
            the browser hit-tests a point up to 1px left of a box, so flush targets each lose a sliver. */}
      <div className={cn('relative flex shrink-0 items-center gap-px', QUEUED_ROW_INSET_VAR)}>
        <QueuedMessageRowTools
          busy={busy}
          deleting={deleting}
          editDisabled={editDisabled}
          extraTool={extraTool}
          onEdit={onEdit}
          onDelete={onDelete}
        />
        {images ? (
          <QueuedMessageImageCount
            images={images}
            // 1px less after the digit, whose own side bearing already widens the gap to the chevron.
            className={cn(
              'h-6 rounded-md pr-[calc(var(--queued-row-inset)-1px)] pl-(--queued-row-inset)',
              QUEUED_ROW_TARGET
            )}
          />
        ) : null}
        {expanded ||
        excerpt ||
        clipped ||
        (replyQuote && (quoteClipped || nativeChatReplySummaryOmits(replyQuote))) ? (
          <QueuedMessageExpandToggle
            expanded={expanded}
            controls={expanded ? textId : undefined}
            onToggle={() => setExpanded(!expanded)}
          />
        ) : null}
        {action}
      </div>
    </div>
  )
}
