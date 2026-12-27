import { useMemo } from 'react'
import { useListedBotHost } from '@/lib/bot-host-views'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { useBotAvatarLook } from '../avatars/bot-avatar-image'
import type { BotOutfitArt } from '../avatars/bot-mascot-look'
import { botFallback } from '../../../../../shared/bots/avatars/bot-avatar-fallback'
import { useNativeChatTabOwnerWorktreeId } from '@/lib/agent-session/tab-identity/use-native-chat-tab-owner'
import type { NativeChatStructuredViewProps } from '../../native-chat/native-chat-view-types'
import { useBotsEnabled } from '@/lib/bot-catalog'
import { useBotForChat, useBotsForHome } from '@/lib/bots/workspaces/bot-workspace'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import type { Bot } from '#shared/bot-types'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { botOwnsChatSession } from '../../../../../shared/bots/chats/bot-chat-identity'
import { selectFolderWorkspaceOnHost } from '../../../store/folder-workspaces/folder-workspace-record-index'

export type BotChatIdentity = {
  showName?: boolean
  /** Its face stands beside its messages, so its turn bar draws none. */
  faceBeside?: boolean
  name: string
  src: string | null
  /** The outfit's art, drawn over `src`. */
  outfit?: BotOutfitArt | null
  fallback: string
}

// Reads nothing: no upload to load.
const NO_BOT_AVATAR: Parameters<typeof useBotAvatarLook>[0] = {
  id: '',
  hostId: LOCAL_EXECUTION_HOST_ID,
  avatar: null
}

/** The bot whose chat this is, from the catalog of the host that owns the session. */
export function useBotChatIdentity(
  workspaceId: string | null,
  sessionId: string | null,
  target: RuntimeClientTarget
) {
  const enabled = useBotsEnabled()
  const scope = parseWorkspaceKey(workspaceId ?? '')
  const folderId = scope?.type === 'folder' ? scope.folderWorkspaceId : null
  const hostId = getRuntimeTargetHostId(target)
  const listed = useListedBotHost(enabled && folderId ? hostId : null)
  const workspace = useAppStoreFieldsWhen(
    listed,
    ['folderWorkspaces', 'repos', 'projectGroups'],
    (state) => (folderId ? selectFolderWorkspaceOnHost(state, folderId, hostId) : undefined),
    undefined
  )
  const bots = useBotsForHome(workspace?.id ?? null)
  return (
    bots.find(
      (bot) =>
        bot.hostId === hostId &&
        botOwnsChatSession(bot, sessionId, workspace?.externalConversations)
    ) ?? null
  )
}

export function useBotChatOwner(
  props: Pick<NativeChatStructuredViewProps, 'tabId' | 'sessionId' | 'target'>
) {
  const ownerWorktreeId = useNativeChatTabOwnerWorktreeId(props.tabId)
  const turnBot = useBotChatIdentity(ownerWorktreeId, props.sessionId, props.target)
  return { ownerWorktreeId, turnBot: useBotFace(turnBot), bot: turnBot }
}

/** How `bot` shows in a chat. */
function useBotFace(bot: Bot | null): BotChatIdentity | null {
  const { src, outfit } = useBotAvatarLook(bot ?? NO_BOT_AVATAR)
  // Keyed on what it shows, not the Bot object: a re-read bot is a new object, and a new identity here
  // would re-render every mounted row of the chat.
  const name = bot?.name ?? null
  const fallback = bot ? botFallback(bot) : null
  return useMemo<BotChatIdentity | null>(
    () => (name !== null && fallback !== null ? { name, src, outfit, fallback } : null),
    [name, src, outfit, fallback]
  )
}

/** The bot speaking in any chat of its home; `turnBot` names it only in its Home Chat and linked ones. */
export function useBotChatSpeaker(
  turnBot: BotChatIdentity | null | undefined,
  named: boolean
): BotChatIdentity | null | undefined {
  const home = useNativeChatVisualOwner()
  const speaker = useBotFace(useBotForChat(named && !turnBot ? home : null))
  const bot = turnBot ?? speaker
  return useMemo(
    () => (bot && named ? { ...bot, showName: true, faceBeside: true } : turnBot),
    [bot, named, turnBot]
  )
}
