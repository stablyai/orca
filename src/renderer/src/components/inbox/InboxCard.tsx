// Every Inbox card's one layout: a meta row (kind, source, tag, time, action), the title on its own line,
// then the body, all from the same left edge and one paragraph gap apart, in Session History's row type.
import { forwardRef, useMemo } from 'react'
import { cn } from '@/lib/class-names'
import { inboxDisplayText } from '../../../../shared/owner-inbox/inbox-plain-text'
import {
  BOT_ITEM_ACTIVITY_CARD_BACKING,
  botItemActivityCardSurface
} from '../bots/items/BotItemActivityCard'
import { BotItemMarkdown } from '../bots/items/BotItemMarkdown'
import { NativeChatMessageTimestamp } from '../native-chat/messages/rows/NativeChatMessageTimestamp'
import { InboxFileLinks } from './InboxFileLinks'

// Session History's row title.
const INBOX_CARD_TITLE =
  'text-[13px] font-medium leading-5 text-foreground [overflow-wrap:anywhere]'

// Session History's preview: muted 12px, bold as its inline emphasis (`!` beats chat's unlayered bold
// rule), headings at body size; paragraphs and lists keep their rhythm scaled down, items 5px apart, bullets on the body's edge.
const INBOX_BODY =
  'text-[12px] leading-4 text-muted-foreground [&_li]:leading-4 [&_p]:my-1.5 [&_:is(ol,ul)]:my-1.5 [&_:is(ol,ul)]:space-y-[5px] [&_ol]:ms-[1.15em] [&_ul]:ms-[1.15em] [&_:is(strong,b)]:font-medium! [&_:is(strong,b)]:text-foreground/80! [&_:is(h1,h2,h3,h4,h5,h6)]:text-[12px]! [&_:is(h1,h2,h3,h4,h5,h6)]:font-medium [&_:is(h1,h2,h3,h4,h5,h6)]:text-foreground/80'

/** A card's replies and answer field: options, Other… and the typed answer at the preview's 12px. */
export const INBOX_CARD_REPLIES =
  'min-w-0 [&_.native-chat-markdown]:text-[12px] [&_:is(button,textarea)]:text-[12px]'

/** A card's body text: Markdown as sent, plain text drawn as a lead line and bullets. */
export function InboxMarkdown({ text }: { text: string }): React.JSX.Element {
  const shown = useMemo(() => inboxDisplayText(text), [text])
  return <BotItemMarkdown text={shown} className={INBOX_BODY} />
}

/** "Workspace · branch": the place as inline emphasis, what tells it apart muted, the separator fainter. */
function SourceLabel({ source }: { source: string }): React.JSX.Element {
  const cut = source.indexOf(' · ')
  return (
    <span title={source} className="max-w-full min-w-0 truncate">
      <span className="font-medium text-foreground/80">
        {cut === -1 ? source : source.slice(0, cut)}
      </span>
      {cut === -1 ? null : (
        <>
          <span className="text-muted-foreground/55"> · </span>
          {source.slice(cut + 3)}
        </>
      )}
    </span>
  )
}

/** "· Model" after the source. It wraps onto the clipped second line when the source plus a 4rem stub
 *  leave no room, so it never costs the source width; with room it grows to its text, then ellipsizes. */
function SourceWithModel({ source, model }: { source: string; model: string }): React.JSX.Element {
  return (
    <div className="flex h-4 min-w-0 flex-wrap content-start items-center overflow-hidden">
      <SourceLabel source={source} />
      <span
        title={model}
        className="max-w-fit shrink-0 grow basis-16 overflow-hidden text-ellipsis whitespace-pre"
      >
        <span className="text-muted-foreground/55"> · </span>
        {model}
      </span>
    </div>
  )
}

type InboxCardProps = {
  /** The 20 px kind tile or bot avatar, on the list's rail. */
  avatar: React.ReactNode
  source: string
  /** The model that sent it, drawn after the source; null or absent when unknown. */
  model?: string | null
  /** After the source, e.g. Needs you. */
  tag?: React.ReactNode
  /** The time the feed orders the card by. */
  at: number
  /** At the far right, e.g. a close or delete button. */
  action?: React.ReactNode
  title?: string
  quiet?: boolean
  /** The workspace whose files the body's paths open in. */
  workspaceId: string | null
  children?: React.ReactNode
} & Omit<React.HTMLAttributes<HTMLDivElement>, 'children' | 'title'>

export const InboxCard = forwardRef<HTMLDivElement, InboxCardProps>(function InboxCard(
  {
    avatar,
    source,
    model,
    tag,
    at,
    action,
    title,
    quiet = false,
    workspaceId,
    children,
    className,
    ...surface
  },
  ref
) {
  return (
    <div className={BOT_ITEM_ACTIVITY_CARD_BACKING}>
      <div
        ref={ref}
        {...surface}
        className={cn(
          botItemActivityCardSurface(quiet),
          'flex flex-col gap-1.5 px-3 py-2.5',
          className
        )}
      >
        <div className="flex h-5 min-w-0 items-center gap-1.5 text-2xs leading-4 text-muted-foreground">
          <span className="flex shrink-0">{avatar}</span>
          {model ? (
            <SourceWithModel source={source} model={model} />
          ) : (
            <SourceLabel source={source} />
          )}
          {tag}
          <div className="ml-auto flex shrink-0 items-center gap-1 pl-1">
            <NativeChatMessageTimestamp
              timestamp={at}
              timeOnly
              className="text-2xs leading-4 tabular-nums text-muted-foreground"
            />
            {action}
          </div>
        </div>
        {title ? <p className={INBOX_CARD_TITLE}>{title}</p> : null}
        <InboxFileLinks workspaceId={workspaceId}>{children}</InboxFileLinks>
      </div>
    </div>
  )
})
