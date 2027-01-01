import { useLayoutEffect, useRef, useState } from 'react'
import { PaneSplitButton } from '@/components/pane-header/PaneActionButton'
import { observeElementResize } from '@/lib/dom/shared-resize-observer'
import { smartPaneSplitSide } from '@/lib/pane-manager/pane-layout/smart-pane-split'

import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import { agentForksConversations } from '#shared/agent-launch/startup/agent-resume-argv'
import type { NativeChatTabSession } from '../../../tab-bar/session-actions/tab-session-history-switch'
import { useDocumentDarkTheme } from '@/hooks/theme/use-document-dark-theme'
import { PaneHeaderEndButtons } from '@/components/pane-header/PaneExpandAndClose'
import { ChatPaneControls } from './ChatPaneControls'
import { useStructuredChatPaneActions } from './use-structured-chat-pane-actions'
import { NativeChatResumeInCliButton } from './NativeChatResumeInCliButton'
import { useBotForChatTab } from '@/lib/bots/workspaces/bot-workspace'
import { BotHomeBanner } from '../../../bots/home-chat/BotHomeBanner'
import { useViewedTeammateName, useViewerHome } from '../../../bots/people/use-viewed-teammate-name'
import { botHomeOfSession, botSharePersonName } from '#shared/bots/chats/bot-home-of'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { isHostedBotChatTab } from '#shared/bots/chats/bot-home-tab'
import { hostlessChatsAreLocal } from '@/lib/workspace/ownership/recorded-workspace-owner'
import { useBotHomeRuleApplies, useBotHostVerified } from '@/lib/bot-host-status'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { NativeChatSettingsButton } from '../../appearance/NativeChatSettingsButton'
import type { NativeChatStructuredViewProps } from '../../native-chat-view-types'
import type { NativeChatHandOff } from './use-native-chat-hand-off'
import { PaneHandOffButton } from '../../../pane-header/PaneHandOffButton'
import {
  PaneHeaderButtons,
  paneHeaderButtonShown,
  type PaneHeaderButtonId
} from '../../../pane-header/PaneHeaderButtons'

const HEADER_STYLE: React.CSSProperties & Record<'--orca-pane-title-bg', string> = {
  '--orca-pane-title-bg': 'var(--chat-canvas)'
}

type NativeChatHeaderHandOff = { open: () => void; disabled: boolean }

function useChatPaneSplitSide() {
  const headerRef = useRef<HTMLDivElement>(null)
  const [side, setSide] = useState<ReturnType<typeof smartPaneSplitSide>>('right')
  useLayoutEffect(() => {
    const pane = headerRef.current?.closest('[data-native-chat-root="true"]')
    if (!pane) {
      return undefined
    }
    const updateSide = (): void => setSide(smartPaneSplitSide(pane.getBoundingClientRect()))
    updateSide()
    return observeElementResize(pane, updateSide)
  }, [])
  return { headerRef, side }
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
  handOff?: NativeChatHeaderHandOff
}): React.JSX.Element {
  const t = useTranslate()
  const { headerRef, side } = useChatPaneSplitSide()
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
  const hostVerified = useBotHostVerified(bot?.hostId ?? LOCAL_EXECUTION_HOST_ID)
  const hostedChat = useAppStore((state) => {
    const tab = state.unifiedTabsByWorktree[worktreeId]?.find((entry) => entry.id === tabId)
    return Boolean(
      state.workspaceSessionReady &&
      tab &&
      tab.entityId === nativeChat.sessionId &&
      isHostedBotChatTab(tab, bot, hostlessChatsAreLocal(state, worktreeId))
    )
  })
  const shown = (button: PaneHeaderButtonId) => (settings: GlobalSettings | null) =>
    paneHeaderButtonShown(settings, button)
  const handOffShown = useAppStoreKey('settings', shown('hand_off'))
  const continueInTerminalShown = useAppStoreKey('settings', shown('open_in_terminal'))
  const splitShown = useAppStoreKey('settings', shown('split'))
  const canContinueInTerminal =
    !onBotPage && Boolean(nativeChat.agent && agentForksConversations(nativeChat.agent))
  const availableButtons: PaneHeaderButtonId[] = [
    ...(handOff ? (['hand_off'] as const) : []),
    ...(canContinueInTerminal ? (['open_in_terminal'] as const) : []),
    'split'
  ]
  const documentDark = useDocumentDarkTheme()
  const light = colorScheme ? colorScheme === 'light' : !documentDark
  const viewerHome = useViewerHome(bot, worktreeId)
  const bannerBot = hostedChat && hostVerified ? bot : null
  // Whose Home this chat is: the Home slot is the viewer's own, or the person's whose workspace this is.
  const homeOf =
    bannerBot && homeRule
      ? nativeChat.sessionId === viewerHome
        ? 'viewer'
        : botHomeOfSession(bannerBot, nativeChat.sessionId)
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
      ref={headerRef}
      className="pane-title-bar z-20"
      data-chromeless=""
      data-bot-side-chat={bannerBot && homeOf === null ? '' : undefined}
      data-active-pane={focused ? '' : undefined}
      data-pane-title-surface={light ? 'light' : 'dark'}
      style={HEADER_STYLE}
    >
      {bannerBot ? (
        <BotHomeBanner
          bot={bannerBot}
          note={homeNote}
          opensPage={homeRule && sharedHost === null}
        />
      ) : null}
      <PaneHeaderButtons
        surface="chat"
        splitSide={side}
        available={availableButtons}
        className="ml-auto gap-0"
      >
        {handOffShown && handOff && focused ? (
          <PaneHandOffButton surface="chat" disabled={handOff.disabled} onHandOff={handOff.open} />
        ) : null}
        <ChatPaneControls
          tabId={tabId}
          worktreeId={worktreeId}
          groupId={groupId}
          lockedHome={actions.lockedHome}
        />
        {continueInTerminalShown && canContinueInTerminal ? (
          <NativeChatResumeInCliButton
            tabId={tabId}
            worktreeId={worktreeId}
            nativeChat={nativeChat}
          />
        ) : null}
        <NativeChatSettingsButton />
        {splitShown ? (
          <PaneSplitButton
            side={side}
            tourTarget={focused ? 'chat-pane-split-target' : undefined}
            onSplitRight={actions.onSplitRight}
            onSplitDown={actions.onSplitDown}
          />
        ) : null}
        <PaneHeaderEndButtons expansion={actions.expansion} close={actions.close} />
      </PaneHeaderButtons>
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
  handOff?: NativeChatHandOff
): React.JSX.Element | null {
  return view.isVisible && worktreeId && view.groupId && !view.contextMenuActions ? (
    <NativeChatPaneHeader
      tabId={view.tabId}
      worktreeId={worktreeId}
      groupId={view.groupId}
      nativeChat={{ sessionId: view.sessionId, agent: view.agent }}
      focused={view.isFocusedGroup}
      colorScheme={colorScheme}
      handOff={
        handOff?.available
          ? { open: handOff.open, disabled: handOff.preparing || handOff.dialog !== null }
          : undefined
      }
    />
  ) : null
}
