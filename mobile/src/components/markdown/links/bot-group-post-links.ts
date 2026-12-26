import { createContext, useContext, useMemo } from 'react'
import {
  parseBotGroupPostLink,
  type BotGroupPostLink
} from '../../../../../src/shared/bots/groups/bot-group-post-link'
import { MarkdownLinkHandlerContext } from './markdown-link-handler'

/** Opens a group room on a post; null where no computer's screen is up to open it on. */
export const BotGroupPostOpenContext = createContext<((link: BotGroupPostLink) => void) | null>(
  null
)

/** The screen's link handler, with links to a room's post opened in the app. */
export function useMarkdownLinkHandler(): (url: string) => void {
  const openLink = useContext(MarkdownLinkHandlerContext)
  const openPost = useContext(BotGroupPostOpenContext)
  return useMemo(
    () => (url: string) => {
      const link = openPost ? parseBotGroupPostLink(url) : null
      if (openPost && link) {
        openPost(link)
      } else {
        openLink(url)
      }
    },
    [openLink, openPost]
  )
}
