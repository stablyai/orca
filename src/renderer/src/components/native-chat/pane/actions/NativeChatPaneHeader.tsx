import { memo, useLayoutEffect, useRef, useState } from 'react'
import { SquareTerminal } from 'lucide-react'
import { paneSplitAction } from '@/components/pane-header/PaneActionButton'
import { observeElementResize } from '@/lib/dom/shared-resize-observer'
import { smartPaneSplitSide } from '@/lib/pane-manager/pane-layout/smart-pane-split'

import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { agentForksConversations } from '#shared/agent-launch/startup/agent-resume-argv'
import type { NativeChatTabSession } from '../../../tab-bar/session-actions/tab-session-history-switch'
import { useDocumentDarkTheme } from '@/hooks/theme/use-document-dark-theme'
import { PaneHeaderEndButtons } from '@/components/pane-header/PaneExpandAndClose'
import { useChatPaneMoves } from './ChatPaneControls'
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
import { useBotHomeRuleApplies } from '@/lib/bot-host-status'
import { chatSettingsAction } from '../../appearance/NativeChatSettingsButton'
import type { NativeChatStructuredViewProps } from '../../native-chat-view-types'
import type { NativeChatSurfaceState } from '../../use-native-chat-surface'
import type { NativeChatHandOff } from './use-native-chat-hand-off'
import { NativeChatSessionTitle } from '../title/NativeChatSessionTitle'
import { paneHandOffAction } from '../../../pane-header/PaneHandOffButton'
import { PaneHeaderButtons, type PaneHeaderAction } from '../../../pane-header/PaneHeaderButtons'

const HEADER_STYLE: React.CSSProperties & Record<'--orca-pane-title-bg', string> = {
  '--orca-pane-title-bg': 'var(--chat-canvas)'
}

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

/** Takes plain values, so a pane redraw that changes none of them leaves its buttons alone. */
export const NativeChatPaneHeader = memo(function NativeChatPaneHeader({
  tabId,
  worktreeId,
  groupId,
  sessionId,
  agent,
  focused,
  colorScheme,
  onHandOff,
  handOffDisabled = false,
  title = 'none'
}: {
  tabId: string
  worktreeId: string
  groupId: string
  sessionId: NativeChatTabSession['sessionId']
  agent: NativeChatTabSession['agent']
  focused: boolean
  colorScheme: React.CSSProperties['colorScheme']
  /** Absent where this chat can't be handed off. */
  onHandOff?: () => void
  handOffDisabled?: boolean
  /** 'concealed' while Find covers the title's spot. */
  title?: 'shown' | 'concealed' | 'none'
}): React.JSX.Element {
  const t = useTranslate()
  const nativeChat = { sessionId, agent }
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
  const hostedChat = useAppStore((state) => {
    const tab = state.unifiedTabsByWorktree[worktreeId]?.find((entry) => entry.id === tabId)
    return Boolean(
      state.workspaceSessionReady &&
      tab &&
      tab.entityId === nativeChat.sessionId &&
      isHostedBotChatTab(tab, bot, hostlessChatsAreLocal(state, worktreeId))
    )
  })
  const canContinueInTerminal =
    !onBotPage && Boolean(nativeChat.agent && agentForksConversations(nativeChat.agent))
  const moves = useChatPaneMoves({ tabId, worktreeId, groupId, lockedHome: actions.lockedHome })
  const buttons: PaneHeaderAction[] = []
  if (onHandOff && focused) {
    buttons.push(paneHandOffAction(t, 'chat', onHandOff, handOffDisabled))
  }
  buttons.push(...moves)
  if (canContinueInTerminal) {
    buttons.push({
      id: 'open_in_terminal',
      icon: <SquareTerminal />,
      label: t(
        'components.tab.bar.SortableTabContextMenu.openTerminalCopy',
        'Open a copy in terminal'
      ),
      render: (menu) => (
        <NativeChatResumeInCliButton
          menu={menu}
          tabId={tabId}
          worktreeId={worktreeId}
          nativeChat={nativeChat}
        />
      )
    })
  }
  buttons.push(
    chatSettingsAction(t),
    paneSplitAction(
      t,
      side,
      actions.onSplitRight,
      actions.onSplitDown,
      focused ? 'chat-pane-split-target' : undefined
    )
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
      ref={headerRef}
      className="pane-title-bar z-20"
      data-chromeless=""
      data-active-pane={focused ? '' : undefined}
      data-pane-title-surface={light ? 'light' : 'dark'}
      style={HEADER_STYLE}
    >
      {homeOf !== null && bot ? (
        <BotHomeBanner bot={bot} note={homeNote} opensPage={sharedHost === null} />
      ) : null}
      <PaneHeaderButtons surface="chat" actions={buttons} className="ml-auto gap-0">
        <PaneHeaderEndButtons expansion={actions.expansion} close={actions.close} />
      </PaneHeaderButtons>
      {/* After the buttons: anchor positioning only sizes from an element laid out first. */}
      {homeOf === null && title !== 'none' ? (
        <NativeChatSessionTitle
          tabId={tabId}
          worktreeId={worktreeId}
          concealed={title === 'concealed'}
        />
      ) : null}
    </div>
  )
})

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
  surface: Pick<NativeChatSurfaceState, 'appearance' | 'find'>,
  viewState: { kind: string },
  handOff?: NativeChatHandOff
): React.JSX.Element | null {
  // No conversation, nothing to name.
  const title = viewState.kind !== 'ready' ? 'none' : surface.find.isOpen ? 'concealed' : 'shown'
  return view.isVisible && worktreeId && view.groupId && !view.contextMenuActions ? (
    <NativeChatPaneHeader
      tabId={view.tabId}
      worktreeId={worktreeId}
      groupId={view.groupId}
      sessionId={view.sessionId}
      agent={view.agent}
      focused={view.isFocusedGroup}
      colorScheme={surface.appearance.colorScheme}
      onHandOff={handOff?.available ? handOff.open : undefined}
      handOffDisabled={handOff !== undefined && (handOff.preparing || handOff.dialog !== null)}
      title={title}
    />
  ) : null
}
