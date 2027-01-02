import { useContext, useMemo, useState, type RefObject } from 'react'
import { Animated as ScrollAnimated } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { MessagesSquare } from 'lucide-react-native'
import type { BotChatSearchAsk } from '#shared/bots/chats/use-bot-chat-search'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { MobileLoadErrorState, MobileStateView } from '../../components/feedback/MobileStateView'
import { MobileOfflineState } from '../../components/host-connection/MobileOfflineState'
import { RouteOfflineBanner } from '../../components/host-connection/RouteOfflineBanner'
import { ListGroup, ListRow } from '../../components/list/ListGroup'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { BottomSearchBar } from '../../components/nav-bar/BottomSearchBar'
import type { NavBarScrollProps } from '../../components/nav-bar/NavBar'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  MobileBotChatTree,
  botChatTreeSearchable,
  botOwnChats,
  type BotChatTreeActions
} from '../chat-tree/MobileBotChatTree'
import { MobileBotTextButton } from '../core/MobileBotTextButton'
import { BotHostConnectedContext } from './bot-host-connected'
import type { PhoneBotChatTree } from '../chat-tree/use-phone-bot-chat-tree'
import { LoadedContent } from '../../components/motion/LoadedContent'
import { dragDismissesKeyboard } from '../../platform/keyboard/drag-dismisses-keyboard'
import { SearchScroll } from '../../components/list/SearchScroll'
import type { ScrollableList } from '../../components/list/list-place'

/** Between the tab and the room its page keeps for the home indicator. */
const TAB_GAP = spacing.sm
/** Through a drop the last matches stay; the new `search` after it asks again. */
const askOnceBack: BotChatSearchAsk = () => new Promise(() => {})

export function homeChatAction(tree: PhoneBotChatTree, actions: BotChatTreeActions) {
  if (tree.kind !== 'tree') {
    return undefined
  }
  const home = tree.chats.find((chat) => chat.origin === 'home' && !chat.closed && !chat.homeOf)
  return home && actions.opens?.(home) !== false ? () => actions.openChat(home) : undefined
}

/** The tree has its own read. Activity can fail while chats are still available. */
export function MobileBotChatsTab({
  bot,
  hostKey,
  tree,
  treeActions,
  online,
  hostName,
  client,
  scrollProps,
  list
}: {
  bot: { id: string; name: string }
  hostKey: string
  tree: PhoneBotChatTree
  treeActions: BotChatTreeActions
  online: boolean
  hostName: string
  client: RpcClient | null
  scrollProps: NavBarScrollProps
  /** The list `scrollProps` holds. */
  list: RefObject<ScrollableList | null>
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const insets = useSafeAreaInsets()
  const connected = useContext(BotHostConnectedContext)
  const [query, setQuery] = useState('')
  const [barHeight, setBarHeight] = useState(0)
  const cannotRefresh = connected && (tree.refreshFailed || tree.chatsUnread)
  const treeChats = tree.kind === 'tree' ? tree.chats : null
  const ownChats = useMemo(() => (treeChats ? botOwnChats(treeChats) : []), [treeChats])
  if (tree.kind !== 'tree' || ownChats.length === 0) {
    if (!online) {
      return <MobileOfflineState hostName={hostName} />
    }
    if (tree.kind === 'loading' || (tree.kind === 'failed' && !connected)) {
      return <MobileStateView loading title={t('bots.chats.loading', 'Loading chats…')} />
    }
    if (tree.kind === 'failed' || cannotRefresh) {
      return (
        <MobileLoadErrorState
          error={null}
          title={t('bots.chats.readFailedTitle', 'Couldn’t load chats')}
          onRetry={tree.retry}
        />
      )
    }
    return (
      <MobileStateView
        icon={MessagesSquare}
        title={t('bots.chats.none', 'No chats yet')}
        message={t('bots.chats.noneBody', 'Conversations with {{bot}} will appear here.', {
          bot: bot.name
        })}
      />
    )
  }
  const searchable = online && botChatTreeSearchable(ownChats)
  return (
    <LoadedContent style={styles.tab}>
      <ScrollAnimated.ScrollView
        {...scrollProps}
        contentContainerStyle={{
          flexGrow: 1,
          paddingBottom: (searchable ? barHeight : 0) + spacing.sm
        }}
        {...dragDismissesKeyboard()}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <RouteOfflineBanner host={{ name: hostName, client, online: connected }} />
        {cannotRefresh ? (
          <ListGroup style={styles.failed}>
            <ListRow
              title={t('bots.chats.refreshFailed', 'Couldn’t refresh chats')}
              wrapTitle
              subtitle={t('bots.chats.lastRead', 'Showing the last available chats.')}
              subtitleLines={0}
              accessory={
                <MobileBotTextButton label={t('common.retry', 'Retry')} onPress={tree.retry} />
              }
            />
          </ListGroup>
        ) : null}
        <MobileBotChatTree
          bot={bot}
          hostKey={hostKey}
          chats={ownChats}
          loadMore={tree.loadMore}
          search={connected ? tree.search : askOnceBack}
          query={searchable ? query : ''}
          onClearSearch={() => setQuery('')}
          actions={treeActions}
        />
      </ScrollAnimated.ScrollView>
      <SearchScroll query={searchable ? query : ''} list={list} />
      {searchable ? (
        <BottomSearchBar
          value={query}
          onChangeText={setQuery}
          placeholder={t('bots.chats.search', 'Search chats and workers')}
          bottomInset={0}
          inSheet
          roomBelow={insets.bottom + TAB_GAP}
          onCoveredHeightChange={setBarHeight}
        />
      ) : null}
    </LoadedContent>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  tab: { flex: 1, marginBottom: TAB_GAP },
  failed: { marginTop: spacing.lg }
}))
