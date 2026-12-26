import type { ReactNode } from 'react'
import { NativeChatLinkProviders } from '../../native-chat/links/actions/NativeChatLinkProviders'
import { BotGroupTranscriptOwner } from './BotGroupTranscriptOwner'
import { useBotGroupMemberLinks, type BotGroupRoomLinks } from './use-bot-group-room-links'

export type BotGroupMemberFiles = Parameters<typeof BotGroupTranscriptOwner>[0]['context']

/** Around words drawn outside a turn: their files resolve in the writer's folder, as a turn's do. */
export function BotGroupMemberProviders({
  files,
  roomLinks,
  tabId,
  isVisible,
  children
}: {
  files: BotGroupMemberFiles
  roomLinks: BotGroupRoomLinks
  tabId: string
  isVisible: boolean
  children: ReactNode
}): React.JSX.Element {
  const links = useBotGroupMemberLinks(files?.fileLinkContext ?? null, roomLinks)
  return (
    <BotGroupTranscriptOwner context={files} sessionId={null} tabId={tabId} isVisible={isVisible}>
      <NativeChatLinkProviders links={links}>{children}</NativeChatLinkProviders>
    </BotGroupTranscriptOwner>
  )
}
