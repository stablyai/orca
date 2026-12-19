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
import {
  MobileBotsListEnd,
  MobileBotsPausedHeader,
  MobileBotsSectionHeader,
  MobileBotsShowMore
} from './MobileBotsSectionHeader'
import {
  HOST_BOTS_PAUSED_OPEN_KEY,
  openHostBotsPaused,
  toggleHostBotListOpen
} from './host-bot-list-opens-store'
import { ensureBotHomeChat } from './host-bots-read'
import { setHostBotsShownAll } from './host-bots-shown-all-store'
import { MobileBotGroupRow } from './MobileBotHomeRow'
import { MobileBotSquadRow } from './MobileBotSquadRow'
import { openMobileBotSquadFold, toggleMobileBotSquadFold } from './bot-squad-fold-store'
import { MobileBotChatPaging, MobileBotChatRow } from './MobileBotChatRows'
import type { MobileBotGroupEditor } from './use-mobile-bot-group-editor'

/** A row of the Bots list, which draws its own dividers: above each bot or group after the first,
 *  none between a bot's chats and lines, which nest by indent alone, as the desktop's do. */
export function isBotsListRow(view: WorktreeRowView | undefined): boolean {
  return Boolean(
    view &&
    (view.botFacts ||
      view.botGroupFacts ||
      view.botWorkspace ||
      view.botChat ||
      view.botChatPaging ||
      view.botsShowMore ||
      view.botsPaused ||
      view.botSquad)
  )
}

/** Expands a folded Squad when opening a flat search result that belongs to it. */
export function withBotSquadRevealOpen<Args extends unknown[]>(
  view: WorktreeRowView,
  open: (...args: Args) => void
): (...args: Args) => void {
  const reveal = view.botSquadReveal
  if (!reveal) {
    return open
  }
  return (...args) => {
    if (reveal.paused) {
      openHostBotsPaused(reveal.hostKey)
    }
    openMobileBotSquadFold(reveal.hostKey, reveal.squadId)
    open(...args)
  }
}

/** The host list's bot parts: the Bots header and its "+", its end lines, and group rows. */
export function useMobileBotsListParts(
  controller: HostScreenController,
  groupEditor: MobileBotGroupEditor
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
          onOpen={withBotSquadRevealOpen(view, openBotChat)}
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
      return <MobileBotChatPaging facts={view.botChatPaging} dimmed={view.dimmed === true} />
    }
    if (view.botSquad) {
      const squadFacts = view.botSquad
      return (
        <MobileBotSquadRow
          facts={squadFacts}
          divider={view.botDivider === true}
          onToggle={() => toggleMobileBotSquadFold(squadFacts.hostKey, squadFacts.squadId)}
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
        onPress={() => {
          if (view.botSquadReveal) {
            openMobileBotSquadFold(view.botSquadReveal.hostKey, view.botSquadReveal.squadId)
          }
          groupEditor.open(groupFacts.group, groupFacts.host?.id)
        }}
        onLongPress={() => groupEditor.showActions(groupFacts.group, groupFacts.host?.id)}
      />
    ) : null
  }
  return { header, footer, groupRow, toggleBot }
}
