import { useCallback, useEffect, type ReactElement, type RefObject } from 'react'
import type { HostInstance } from 'react-native'
import { chatPaneKey } from '../../../src/shared/agent-session/view/chat-pane-address'
import type { HostScreenController } from '../host-screen/use-host-screen-controller'
import { rpcClientForExecutionHost } from '../worktree/execution-hosts/execution-host-scoped-rpc-client'
import type {
  Section,
  WorkspaceListItem,
  Worktree,
  WorktreeRowView
} from '../worktree/workspace-list/workspace-list-types'
import { getBotSidebarFolderGroupKey } from '../../../src/shared/bots/bot-sidebar-folders'
import {
  MobileBotsListEnd,
  MobileBotsPausedHeader,
  MobileBotsSectionHeader,
  MobileBotsShowMore
} from './MobileBotsSectionHeader'
import { HOST_BOTS_PAUSED_OPEN_KEY, toggleHostBotListOpen } from './host-bot-list-opens-store'
import { ensureBotHomeChat } from './host-bots-read'
import { setHostBotsShownAll } from './host-bots-shown-all-store'
import { MobileBotGroupRow } from './MobileBotHomeRow'
import { MobileBotChatPaging, MobileBotChatRow } from './MobileBotChatRows'
import type { MobileBotGroupEditor } from './use-mobile-bot-group-editor'
import type { useMobileBotLinkActions } from './use-mobile-bot-link-actions'
import { MobileBotFolderRow } from './MobileBotFolderRow'
import { MobileBotMemberRow } from './MobileBotMemberRow'
import { openMobileBotSidebarFold, toggleMobileBotSidebarFold } from './bot-sidebar-fold-store'

/** A row of the Bots list, which draws its own dividers: above each bot or group after the first,
 *  none between a bot's chats and lines, which nest by indent alone, as the desktop's do. */
export function isBotsListRow(view: WorktreeRowView | undefined): boolean {
  return Boolean(
    view &&
    (view.botFacts ||
      view.botGroupFacts ||
      view.botFolder ||
      view.botMember ||
      view.botWorkspace ||
      view.botChat ||
      view.botChatPaging ||
      view.botsShowMore ||
      view.botsPaused)
  )
}

type OpenWorktreeRow = (
  row: Pick<Worktree, 'worktreeId' | 'hostId' | 'displayName' | 'repo'>,
  paneKey?: string
) => void

/** Unfolds a flat search hit's folders before opening it. */
export function withBotSidebarRevealOpen(
  view: WorktreeRowView,
  open: OpenWorktreeRow
): OpenWorktreeRow {
  const reveal = view.botSidebarReveal
  if (!reveal) {
    return open
  }
  return (row, paneKey) => {
    for (const folderId of reveal.folderIds) {
      openMobileBotSidebarFold(reveal.hostKey, getBotSidebarFolderGroupKey(folderId))
    }
    open(row, paneKey)
  }
}

/** The host list's bot parts: the Bots header and its "+", its end lines, and group rows. */
export function useMobileBotsListParts(
  controller: HostScreenController,
  groupEditor: MobileBotGroupEditor,
  linkActions: ReturnType<typeof useMobileBotLinkActions>
) {
  const {
    newBot,
    hostId,
    client,
    hostCapabilities,
    actions: { openWorktreeSession, navigationSeqRef }
  } = controller
  useEffect(
    () => () => {
      navigationSeqRef.current += 1
    },
    [navigationSeqRef]
  )
  /** Opens a chat row; an unmade Home Chat starts on the host first so it lands on Home Chat. */
  const openBotChat = useCallback(
    (home: Worktree, paneKey?: string, botId?: string) => {
      const seq = ++navigationSeqRef.current
      if (paneKey || !botId || !client) {
        openWorktreeSession(home, paneKey)
        return
      }
      const rowClient = rpcClientForExecutionHost(client, hostCapabilities, home.hostId)
      if (!rowClient) {
        openWorktreeSession(home)
        return
      }
      void ensureBotHomeChat(rowClient, botId, { failWhenDisconnected: true }).then(
        ({ sessionId }) => {
          if (navigationSeqRef.current === seq) {
            openWorktreeSession(home, sessionId ? chatPaneKey(sessionId) : undefined)
          }
        }
      )
    },
    [openWorktreeSession, navigationSeqRef, client, hostCapabilities]
  )
  /** Opens or folds a bot's chats on this phone alone. */
  const toggleBot = useCallback(
    ({ view }: WorkspaceListItem) => {
      if (hostId && view.lineageGroupKey) {
        toggleHostBotListOpen(hostId, view.lineageGroupKey)
      }
    },
    [hostId]
  )
  /** The Bots header for its section; null for every other section. */
  const header = (
    section: Section,
    collapsedKeys: ReadonlySet<string>,
    pendingKeys: ReadonlySet<string>,
    toggle: (collapseKey: string) => void
  ): ReactElement | null => {
    if (!section.title || !section.botPreview) {
      return null
    }
    const collapseKey = section.collapseKey ?? section.key
    const newBotHostId = section.newBotHostId
    // One "+" for every computer: New bot picks where it runs; New group is this computer's.
    const onNew = (anchor: RefObject<HostInstance | null>) =>
      groupEditor.chooseNew(() => newBot.open(newBotHostId ?? null), section.botCount ?? 0, anchor)
    return (
      <MobileBotsSectionHeader
        section={section}
        collapsed={collapsedKeys.has(collapseKey)}
        pending={pendingKeys.has(collapseKey)}
        onToggle={() => {
          toggle(collapseKey)
          // Folding is the way back to the first bots: it opens again capped.
          if (hostId) {
            setHostBotsShownAll(hostId, false)
          }
        }}
        onNew={newBotHostId ? onNew : null}
      />
    )
  }
  /** The Bots list's end lines, unless it is folded (a list with no bot can't fold); null for
   *  every other section. */
  const footer = (section: Section, collapsedKeys: ReadonlySet<string>): ReactElement | null =>
    section.endLines &&
    !((section.count ?? 0) > 0 && collapsedKeys.has(section.collapseKey ?? section.key)) ? (
      <MobileBotsListEnd lines={section.endLines} underRows={section.data.length > 0} />
    ) : null
  /** A bot group's row, or a bot's chat or paging row; null for every other row. */
  const groupRow = (
    item: Worktree,
    view: WorktreeRowView,
    isReadOnly: boolean
  ): ReactElement | null => {
    if (view.botChat) {
      return (
        <MobileBotChatRow
          home={item}
          facts={view.botChat}
          dimmed={view.dimmed === true}
          isReadOnly={isReadOnly}
          treeDepth={view.botTreeDepth ?? 0}
          onOpen={openBotChat}
        />
      )
    }
    if (view.botsShowMore) {
      return (
        <MobileBotsShowMore
          hidden={view.botsShowMore.hidden}
          onPress={() => hostId && setHostBotsShownAll(hostId, true)}
        />
      )
    }
    if (view.botsPaused) {
      return (
        <MobileBotsPausedHeader
          facts={view.botsPaused}
          onToggle={() => hostId && toggleHostBotListOpen(hostId, HOST_BOTS_PAUSED_OPEN_KEY)}
        />
      )
    }
    if (view.botChatPaging) {
      return (
        <MobileBotChatPaging
          facts={view.botChatPaging}
          dimmed={view.dimmed === true}
          treeDepth={view.botTreeDepth ?? 0}
        />
      )
    }
    if (view.botFolder) {
      const facts = view.botFolder
      return (
        <MobileBotFolderRow
          facts={facts}
          depth={view.botTreeDepth ?? 0}
          divider={view.botDivider === true}
          onToggle={() => toggleMobileBotSidebarFold(facts.hostKey, facts.foldKey)}
        />
      )
    }
    if (view.botMember) {
      const facts = view.botMember
      return (
        <MobileBotMemberRow
          facts={facts}
          depth={view.botTreeDepth ?? 0}
          disabled={isReadOnly}
          onPress={() =>
            controller.actions.openWorktreeSession(
              item,
              facts.chatSessionId ? chatPaneKey(facts.chatSessionId) : undefined
            )
          }
          onLongPress={() => linkActions.show(facts, item)}
        />
      )
    }
    const groupFacts = view.botGroupFacts
    return groupFacts ? (
      <MobileBotGroupRow
        item={item}
        facts={groupFacts}
        isReadOnly={isReadOnly}
        divider={view.botDivider === true}
        treeDepth={view.botTreeDepth ?? 0}
        onPress={() => groupEditor.open(groupFacts.group, groupFacts.host?.id)}
        onLongPress={() => groupEditor.showActions(groupFacts.group, groupFacts.host?.id)}
      />
    ) : null
  }
  return {
    header,
    footer,
    groupRow,
    toggleBot,
    showBodyLinkActions: linkActions.showBody
  }
}
