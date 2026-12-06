// A group home's per-member Needs you publishers, mounted beside the panel content: the group's
// Home tab badge reads the published counts, and its only publisher used to be the open panel,
// which unmounts when another tab (a plugin's) is active — dropping the badge to 0. These readers
// stay mounted while the group home is the active workspace, so the count is published either way;
// when the panel is open both publish the same number from the same shared reads.
import { memo } from 'react'
import type { Bot } from '../../../../shared/bot-types'
import { useBotNeedsYouCount, useBotNow } from './use-bot-now'

const MemberNeedsYouPublisher = memo(function MemberNeedsYouPublisher({ bot }: { bot: Bot }): null {
  const botNow = useBotNow(bot)
  useBotNeedsYouCount(bot, botNow)
  return null
})

export function BotGroupNeedsYouPublisher({
  members
}: {
  members: readonly Bot[]
}): React.JSX.Element | null {
  if (members.length === 0) {
    return null
  }
  return (
    <>
      {members.map((bot) => (
        <MemberNeedsYouPublisher key={bot.id} bot={bot} />
      ))}
    </>
  )
}
