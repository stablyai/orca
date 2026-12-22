import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { botSettingsPaneKey } from '../../bots/bot-items-page-host'
import { chatPaneKey } from '../../../../src/shared/agent-session/view/chat-pane-address'

// The computer screen's chain: the list row, the bot's home row, and what it hands the drawn row.
vi.mock('lucide-react-native', () => ({
  Bell: 'Bell',
  ChevronDown: 'ChevronDown',
  ChevronRight: 'ChevronRight',
  Eye: 'Eye',
  EyeOff: 'EyeOff',
  GitBranch: 'GitBranch',
  Pin: 'Pin',
  PinOff: 'PinOff'
}))
vi.mock('react-native', () => ({ Pressable: 'Pressable', Text: 'Text', View: 'View' }))
vi.mock('../../platform/haptics/haptics', () => ({ triggerMediumImpact: () => {} }))
vi.mock('../../theme/mobile-theme', () => ({ spacing: {}, type: {} }))
vi.mock('../../theme/themed-styles', () => ({
  useThemedStyles: () => ({}),
  themedStyleSheet: () => ({})
}))
vi.mock('../../theme/use-mobile-color-scheme', () => ({ useMobileColors: () => ({}) }))
vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback,
  useMobileUiLocale: () => 'en'
}))
vi.mock('../../i18n/ui-intl-locale', () => ({ intlLocaleFor: () => 'en' }))
vi.mock('../../hooks/use-now', () => ({ useNow: () => 0, useSharedNow: () => 0 }))
vi.mock('../catalog/structural-equality', () => ({ areStructurallyEqual: () => false }))
vi.mock('../project-sections/project-group-indent', () => ({ projectGroupRowIndent: () => 0 }))
vi.mock('../workspace-list/workspace-row-filtering', () => ({ isWorktreeActive: () => false }))
vi.mock('./worktree-meta-glyph-presence', () => ({ getWorktreeMetaGlyphPresence: () => ({}) }))
vi.mock('../../bots/MobileBotChatRows', () => ({ MobileBotWorkerLine: 'MobileBotWorkerLine' }))
vi.mock('./BotLineAgentLogos', () => ({ BotLineAgentLogos: 'BotLineAgentLogos' }))
vi.mock('../agent-lineage/agent-row-display', () => ({
  agentDotState: () => null,
  formatTimeAgo: () => ''
}))
vi.mock('./BotLineAgentMore', () => ({ BotLineAgentMore: 'BotLineAgentMore' }))
vi.mock('../../agents/presentation/AgentSpinner', () => ({ AgentSpinner: 'AgentSpinner' }))
vi.mock('./HostContextPill', () => ({ HostContextPill: 'HostContextPill' }))
vi.mock('../../components/icons/HostKindIcon', () => ({ HostKindIcon: 'HostKindIcon' }))
vi.mock('../../components/icons/MobileRepoIcon', () => ({ MobileRepoIcon: 'MobileRepoIcon' }))
vi.mock('../agent-lineage/presentation/WorktreeAgentList', () => ({
  WorktreeAgentList: 'WorktreeAgentList'
}))
vi.mock('./WorktreeMetaGlyphs', () => ({
  WorktreeMetaGlyphs: 'WorktreeMetaGlyphs',
  prStateColor: () => ''
}))
vi.mock('./worktree-list-row-styles', () => ({ worktreeListRowStylesSheet: {} }))
vi.mock('../../source-control/review/status/PrStateIcon', () => ({ PrStateIcon: 'PrStateIcon' }))
vi.mock('./WorktreeUnsavedName', () => ({ WorktreeUnsavedName: 'WorktreeUnsavedName' }))
vi.mock('../../components/list/SwipeRowActions', () => ({ SwipeRowActions: 'SwipeRowActions' }))
vi.mock('../../bots/mobile-bot-row-line', () => ({
  mobileBotGroupLine: () => null,
  mobileBotRowLimitAndPane: () => ({ limitText: null }),
  mobileBotRowLine: () => null,
  mobileBotRowLineText: () => '',
  mobileBotRowNeedsYou: () => 0,
  sideChatPaneKey: () => undefined,
  waitingRows: () => []
}))
vi.mock('../../bots/use-mobile-bot-usage-limit-stop', () => ({
  useMobileBotUsageLimitStop: () => null
}))
vi.mock('../../home/feed-ask-line', () => ({ feedAskLine: () => '' }))
vi.mock('../../bots/BotFace', () => ({ BotFace: 'BotFace' }))
vi.mock('../../bots/MobileBotAvatar', () => ({ MobileBotAvatar: 'MobileBotAvatar' }))
vi.mock('../../bots/MobileBotFaceStack', () => ({ MobileBotFaceStack: 'MobileBotFaceStack' }))
vi.mock('../../bots/MobileConnectorSourceIcon', () => ({
  MobileConnectorSourceIcon: 'MobileConnectorSourceIcon'
}))
vi.mock('../../bots/MobileBotRowView', () => ({ MobileBotRowView: 'MobileBotRowView' }))
vi.mock('../../bots/MobileBotRowBadges', () => ({ MobileBotUpNextCount: 'MobileBotUpNextCount' }))

const { WorktreeListRow } = await import('./WorktreeListRow')

const item = {
  worktreeId: 'w1',
  displayName: 'IT',
  branch: '',
  repo: '',
  agents: [],
  unread: false,
  isActive: false
}

function rowSettings(props: {
  offline?: boolean
  isReadOnly?: boolean
  down?: boolean
  noSettings?: boolean
}) {
  const onBotSettings = vi.fn()
  const view = {
    botFacts: {
      botId: 'b1',
      line: { chatSessionId: 'chat-1' },
      workspaceIds: [],
      host: props.down ? { id: 'h', label: 'Server', word: 'Offline' } : undefined
    }
  }
  let tree: ReturnType<typeof create> | undefined
  act(() => {
    tree = create(
      createElement(WorktreeListRow, {
        item,
        view,
        isReadOnly: props.isReadOnly ?? false,
        offline: props.offline,
        pairedHostId: 'h1',
        cardDetails: {},
        onPress: () => {},
        onBotSettings: props.noSettings ? undefined : onBotSettings
      } as never)
    )
  })
  const onSettings = tree!.root.findByType('MobileBotRowView' as never).props.onSettings as
    | (() => void)
    | undefined
  return { onSettings, onBotSettings }
}

describe('computer screen bot row settings button', () => {
  it('opens the settings over the bot chat', () => {
    const { onSettings, onBotSettings } = rowSettings({})
    onSettings?.()
    expect(onBotSettings).toHaveBeenCalledWith(
      item,
      botSettingsPaneKey(chatPaneKey('chat-1')),
      'b1'
    )
  })

  // noSettings: the list hands no opener where the bot's computer can't open its settings.
  it.each([{ offline: true }, { isReadOnly: true }, { down: true }, { noSettings: true }])(
    'draws none for %o',
    (props) => {
      expect(rowSettings(props).onSettings).toBeUndefined()
    }
  )
})
