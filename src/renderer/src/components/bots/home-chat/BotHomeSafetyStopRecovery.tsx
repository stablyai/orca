import { useTranslate } from '@/i18n/use-translate'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { useBotForChat } from '@/lib/bots/workspaces/bot-workspace'
import type { Bot } from '#shared/bot-types'
import { isBotHomeSafetyStop } from '#shared/bots/chats/bot-home-recovery'
import { NativeChatActionButton } from '../../native-chat/composer/controls/NativeChatActionButton'
import {
  isNativeChatFailureRowResolved,
  useNativeChatHostSetupView
} from '../../native-chat/host-access/native-chat-host-setup'
import { useNewBotHomeChat } from '../chats/use-bot-new-chat-launch'
import { useViewerHome } from '../people/use-viewed-teammate-name'

/** Recovery action on a Home Chat's safety-stop notice, where a fresh Home is the way out. */
export function BotHomeSafetyStopRecovery({
  failureKind,
  rowId
}: {
  failureKind: string | undefined
  rowId: string | undefined
}): React.JSX.Element | null {
  if (failureKind !== 'providerSafetyStopped') {
    return null
  }
  return <EligibleBotHomeSafetyStopRecovery rowId={rowId} />
}

function EligibleBotHomeSafetyStopRecovery({
  rowId
}: {
  rowId: string | undefined
}): React.JSX.Element | null {
  const setup = useNativeChatHostSetupView()
  const owner = useNativeChatVisualOwner()
  const bot = useBotForChat(owner)
  // The reset acts on the viewer's own Home (the server derives the person from its scope,
  // never params), so a teammate's Home shown in this window must not offer it.
  const viewerHome = useViewerHome(bot, owner?.worktreeId ?? '')
  const resolved = isNativeChatFailureRowResolved(setup, rowId)
  if (
    resolved ||
    !bot ||
    !owner ||
    viewerHome === null ||
    owner.sessionId !== viewerHome ||
    !isBotHomeSafetyStop(bot, owner.sessionId, 'providerSafetyStopped')
  ) {
    return null
  }
  return <BotHomeSafetyStopRecoveryButton bot={bot} workspaceId={owner.worktreeId} />
}

function BotHomeSafetyStopRecoveryButton({
  bot,
  workspaceId
}: {
  bot: Bot
  workspaceId: string
}): React.JSX.Element {
  const t = useTranslate()
  const newHomeChat = useNewBotHomeChat(bot, workspaceId)
  return (
    <NativeChatActionButton primary onClick={() => void newHomeChat()}>
      {t('bots.newHomeChat.recoveryAction', 'Start new Home Chat')}
    </NativeChatActionButton>
  )
}
