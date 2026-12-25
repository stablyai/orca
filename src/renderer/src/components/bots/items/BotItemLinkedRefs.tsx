// A linked event's refs as Activity shows them: a PR or issue as `owner/repo#n` with its state, another
// web link as its URL, both opening on click; a path or other word without the `file:` kind its event
// stores. A line break is offered after each `/` of a path and before a query's `?`, `&` or `#`, so a
// long ref wraps between its parts rather than mid-word.
import { Fragment } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useNativeChatLinkClick } from '@/components/native-chat/links/actions/native-chat-link-click-context'
import { getTaskPageGitHubWorkItemStateLabel } from '@/components/task-page/github/listing/task-page-github-work-item-status'
import type { BotItemGitHubRow } from '../../../../../shared/bots/items/bot-item-link-rows'
import type { BotItemLinkView } from '../../../../../shared/bots/items/bot-items'
import {
  botItemLinkedRef,
  botItemWorkLinks,
  type BotItemLinkedRef
} from '../../../../../shared/bots/items/bot-item-work-links'
import { gitHubIcon, useOpenWeb } from './BotItemLinks'
import { useBotItemLivePr } from './use-bot-item-live-pr'

// Where a linked event's refs go in its translated sentence.
const LINKS_SLOT = '\u0000'
// After a slash that ends a path part (never in `https://` or after a leading `/`), or before a query part.
const BREAKS = /(?<=[^\s:/]\/)|(?=[?&#])/

/** A ref's parts, each with where it starts in the ref (its stable key). */
function partsOf(ref: string): { part: string; at: number }[] {
  let at = 0
  return ref.split(BREAKS).map((part) => {
    const start = at
    at += part.length
    return { part, at: start }
  })
}

function RefWords({ text }: { text: string }): React.JSX.Element {
  return (
    <>
      {partsOf(text).map(({ part, at }) => (
        <Fragment key={at}>
          {at > 0 ? <wbr /> : null}
          {part}
        </Fragment>
      ))}
    </>
  )
}

function StateMark({ row: hostRow }: { row: BotItemGitHubRow }): React.JSX.Element | null {
  // Shows what any chip has already looked up; a line of history starts no lookup of its own.
  const row = useBotItemLivePr(hostRow, false)
  const t = useTranslate()
  return row.state ? (
    <span
      role="img"
      aria-label={getTaskPageGitHubWorkItemStateLabel({ type: row.type, state: row.state }, t)}
      className="mr-1 inline-block align-[-2px]"
    >
      {gitHubIcon(row)}
    </span>
  ) : null
}

function RefLink({ target, url }: { target: BotItemLinkedRef; url: string }): React.JSX.Element {
  const openWeb = useOpenWeb()
  const onLinkClick = useNativeChatLinkClick()
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className="rounded-sm text-foreground/80 underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      onClick={(event) => {
        openWeb(url, event)
        // After the opener, which reads this to tell a click it handled: the window never navigates.
        event.preventDefault()
      }}
      // A middle click goes where a Markdown link's does.
      onAuxClick={(event) => {
        if (event.button === 1) {
          onLinkClick?.(event, url)
        }
      }}
    >
      {target.row ? <StateMark row={target.row} /> : null}
      <RefWords text={target.text} />
    </a>
  )
}

function BotItemLinkedRefs({
  links,
  itemLinks
}: {
  links: readonly string[]
  /** The item's links as read now, for a PR or issue's state. */
  itemLinks: readonly BotItemLinkView[]
}): React.JSX.Element {
  const rows = botItemWorkLinks(itemLinks)
  return (
    <>
      {links.map((link) => {
        const target = botItemLinkedRef(link, rows)
        return (
          // A ref is linked once per event, so its words key it.
          <Fragment key={link}>
            {link === links[0] ? null : ', '}
            {target.url ? (
              <RefLink target={target} url={target.url} />
            ) : (
              <RefWords text={target.text} />
            )}
          </Fragment>
        )
      })}
    </>
  )
}

/** "<actor> linked <refs>": translated around the refs, which render with their own break points. */
export function BotItemLinkedSentence({
  by,
  links,
  itemLinks
}: {
  by: React.ReactNode
  links: readonly string[]
  itemLinks: readonly BotItemLinkView[]
}): React.JSX.Element {
  const t = useTranslate()
  const [before = '', after = ''] = t('bots.items.activity.linked', 'linked {{links}}', {
    links: LINKS_SLOT
  }).split(LINKS_SLOT)
  return (
    <>
      {by} {before}
      <BotItemLinkedRefs links={links} itemLinks={itemLinks} />
      {after}
    </>
  )
}
