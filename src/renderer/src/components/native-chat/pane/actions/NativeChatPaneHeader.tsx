import { useTranslate } from '@/i18n/use-translate'
import { MessageSquarePlus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import { agentForksConversations } from '../../../../../../shared/agent-launch/startup/agent-resume-argv'
import type { NativeChatTabSession } from '../../../tab-bar/session-actions/tab-session-history-switch'
import { useDocumentDarkTheme } from '@/hooks/theme/use-document-dark-theme'
import { useStructuredChatPaneActions } from './use-structured-chat-pane-actions'
import { NativeChatResumeInCliButton } from './NativeChatResumeInCliButton'
import { NativeChatPaneSplitButton } from './NativeChatPaneSplitButton'
import { useBotForChatTab } from '@/lib/bots/workspaces/bot-workspace'
import { BotHomeBanner } from '../../../bots/home-chat/BotHomeBanner'
import { useViewedTeammateName, useViewerHome } from '../../../bots/people/use-viewed-teammate-name'
import {
  botHomeOfSession,
  botSharePersonName
} from '../../../../../../shared/bots/chats/bot-home-of'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { isHostedBotChatTab } from '../../../../../../shared/bots/chats/bot-home-tab'
import { hostlessChatsAreLocal } from '@/lib/workspace/ownership/recorded-workspace-owner'
import { useBotHomeRuleApplies } from '@/lib/bot-host-status'
import { NativeChatSettingsButton } from '../../appearance/NativeChatSettingsButton'
import type { NativeChatStructuredViewProps } from '../../native-chat-view-types'
import { nativeChatHandOffButtonState } from './native-chat-handoff-button-state'

const HEADER_STYLE: React.CSSProperties & Record<'--orca-pane-title-bg', string> = {
  '--orca-pane-title-bg': 'var(--chat-canvas)'
}

export function NativeChatPaneHeader({
  tabId,
  worktreeId,
  groupId,
  nativeChat,
  focused,
  colorScheme,
  handOff
}: {
  tabId: string
  worktreeId: string
  groupId: string
  nativeChat: NativeChatTabSession
  focused: boolean
  colorScheme: React.CSSProperties['colorScheme']
  handOff?: { available: boolean; preparing: boolean; open: () => void }
}): React.JSX.Element {
  const t = useTranslate()
  const handOffButton = nativeChatHandOffButtonState(handOff)
  const actions = useStructuredChatPaneActions(tabId, worktreeId, groupId)
  const tabHostId = useAppStoreEntry(
    'unifiedTabsByWorktree',
    worktreeId,
    (value) => value?.find((entry) => entry.id === tabId)?.executionHostId
  )
  const bot = useBotForChatTab(worktreeId, tabHostId)
  // A bot's chats stay native chats.
  const onBotPage = bot !== null
  const homeRule = useBotHomeRuleApplies(bot)
  const hostedChat = useAppStore((state) => {
    const tab = state.unifiedTabsByWorktree[worktreeId]?.find((entry) => entry.id === tabId)
    return Boolean(
      state.workspaceSessionReady &&
      tab &&
      tab.entityId === nativeChat.sessionId &&
      isHostedBotChatTab(tab, bot, hostlessChatsAreLocal(state, worktreeId))
    )
  })
  const continueInTerminalShown = useAppStoreKey(
    'settings',
    (settings) => settings?.nativeChatContinueInTerminalButton !== false
  )
  const documentDark = useDocumentDarkTheme()
  const light = colorScheme ? colorScheme === 'light' : !documentDark
  const viewerHome = useViewerHome(bot, worktreeId)
  // Whose Home this chat is: the Home slot is the viewer's own, or the person's whose workspace this is.
  const homeOf =
    hostedChat && homeRule && bot
      ? nativeChat.sessionId === viewerHome
        ? 'viewer'
        : botHomeOfSession(bot, nativeChat.sessionId)
      : null
  const sharedHost = useSharedBotHostOf(bot?.hostId ?? LOCAL_EXECUTION_HOST_ID)
  const viewedPerson = useViewedTeammateName(homeOf === 'owner' ? worktreeId : '')
  const homePerson =
    homeOf === 'owner'
      ? viewedPerson
      : homeOf && homeOf !== 'viewer' && bot
        ? botSharePersonName(bot, homeOf.accountId)
        : null
  const homeNote =
    homeOf === null
      ? undefined
      : homePerson !== null
        ? t('bots.chats.personHome', '{{name}}’s Home', { name: homePerson })
        : sharedHost
          ? t('bots.share.sharedBy', 'Shared by {{name}}', { name: sharedHost.ownerName })
          : undefined
  return (
    <div
      className="pane-title-bar z-20"
      data-chromeless=""
      data-active-pane={focused ? '' : undefined}
      data-pane-title-surface={light ? 'light' : 'dark'}
      style={HEADER_STYLE}
    >
      {homeOf !== null && bot ? (
        <BotHomeBanner bot={bot} note={homeNote} opensPage={sharedHost === null} />
      ) : null}
      <div className="pane-title-actions ml-auto flex shrink-0 items-center gap-0">
        {continueInTerminalShown &&
        !onBotPage &&
        nativeChat.agent &&
        agentForksConversations(nativeChat.agent) ? (
          <NativeChatResumeInCliButton
            tabId={tabId}
            worktreeId={worktreeId}
            nativeChat={nativeChat}
          />
        ) : null}
        {handOffButton ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="pane-title"
                size="icon-xs"
                aria-label={t(
                  'components.agentSessionContinuation.handOffToAnotherAgent',
                  'Hand Off to Agent'
                )}
                disabled={handOffButton.disabled}
                aria-busy={handOffButton.disabled || undefined}
                onClick={(event) => {
                  event.stopPropagation()
                  handOff?.open()
                }}
              >
                <MessageSquarePlus className="size-3" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={4}>
              {t(
                'components.agentSessionContinuation.handOffToAnotherAgent',
                'Hand Off to Agent'
              )}
            </TooltipContent>
          </Tooltip>
        ) : null}
        <NativeChatPaneSplitButton
          focused={focused}
          onSplitRight={actions.onSplitRight}
          onSplitDown={actions.onSplitDown}
        />
        <NativeChatSettingsButton />
      </div>
    </div>
  )
}

export function nativeChatPaneHeader(
  view: Pick<
    NativeChatStructuredViewProps,
    | 'tabId'
    | 'groupId'
    | 'sessionId'
    | 'agent'
    | 'isVisible'
    | 'isFocusedGroup'
    | 'contextMenuActions'
  >,
  worktreeId: string | null,
  colorScheme: React.CSSProperties['colorScheme'],
  handOff?: { available: boolean; preparing: boolean; open: () => void }
): React.JSX.Element | null {
  return view.isVisible && worktreeId && view.groupId && !view.contextMenuActions ? (
    <NativeChatPaneHeader
      tabId={view.tabId}
      worktreeId={worktreeId}
      groupId={view.groupId}
      nativeChat={{ sessionId: view.sessionId, agent: view.agent }}
      focused={view.isFocusedGroup}
      colorScheme={colorScheme}
      handOff={handOff}
    />
  ) : null
}
