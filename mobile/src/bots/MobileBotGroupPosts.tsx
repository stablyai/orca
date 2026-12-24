import { useContext, useMemo, useState, type ComponentProps } from 'react'
import {
  nextBotGroupFold,
  type BotGroupFoldedRow
} from '../../../src/shared/bots/bot-group-peer-exchange'
import type { BotGroupRoomRow } from '../../../src/shared/bots/bot-group-room-order'
import { MobileBotGroupExchangeRowContext } from './MobileBotGroupPeerExchange'
import { MobileBotGroupPost } from './MobileBotGroupPost'
import { MobileBotGroupReaderContext } from './mobile-bot-group-reader-context'

type PostProps = Omit<ComponentProps<typeof MobileBotGroupPost>, 'message'>

/** The room's posts, what members told each other folded into the answers it led to. */
export function MobileBotGroupPosts({
  timeline,
  ...post
}: PostProps & { timeline: readonly BotGroupRoomRow[] }): React.JSX.Element {
  const { away } = useContext(MobileBotGroupReaderContext)
  const [lastFold, setLastFold] = useState(() => nextBotGroupFold(null, timeline, false))
  const fold = nextBotGroupFold(lastFold, timeline, away)
  if (fold !== lastFold) {
    setLastFold(fold)
  }
  const { client, hostKey, visible, botFolderById, sessions, fontScale, onStop, onReply } = post
  // Scrolling away and back changes nothing here, so it draws no post again.
  const posts = useMemo(() => {
    const renderPost = (message: BotGroupFoldedRow) => (
      <MobileBotGroupPost
        key={message.id}
        {...{ message, client, hostKey, visible, botFolderById, sessions, fontScale }}
        onStop={onStop}
        onReply={onReply}
      />
    )
    return (
      <MobileBotGroupExchangeRowContext value={renderPost}>
        {fold.shown.map(renderPost)}
      </MobileBotGroupExchangeRowContext>
    )
  }, [fold.shown, client, hostKey, visible, botFolderById, sessions, fontScale, onStop, onReply])
  return posts
}
