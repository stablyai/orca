import { useCallback, type ReactElement, type RefObject } from 'react'
import type { HostInstance } from 'react-native'
import type { HostScreenController } from '../host-screen/use-host-screen-controller'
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
import { HOST_BOTS_PAUSED_OPEN_KEY, toggleHostBotListOpen } from './host-bot-list-opens-store'
import { setHostBotsShownAll } from './host-bots-shown-all-store'
import { MobileBotGroupRow } from './MobileBotGroupRow'
import { MobileBotChatPaging, MobileBotChatRow } from './MobileBotChatRows'
import { useMobileBotGroupEditor } from './use-mobile-bot-group-editor'
import { useMobileBotRowActions } from './use-mobile-bot-row-actions'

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
      view.botsPaused)
  )
}

/** The host list's bot parts: the Bots header and its "+", its end lines, group rows, a bot row's
 *  long press, and their sheets. */
export function useMobileBotsListParts(controller: HostScreenController) {
  const groupEditor = useMobileBotGroupEditor(controller)
  const botActions = useMobileBotRowActions(controller)
  const { newBot, hostId } = controller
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
          onOpen={controller.actions.openWorktreeSession}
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
    const groupFacts = view.botGroupFacts
    return groupFacts ? (
      <MobileBotGroupRow
        item={item}
        facts={groupFacts}
        isReadOnly={isReadOnly}
        divider={view.botDivider === true}
        onPress={() => groupEditor.open(groupFacts.group, groupFacts.host?.id)}
        onLongPress={() => groupEditor.showActions(groupFacts.group, groupFacts.host?.id)}
      />
    ) : null
  }
  /** A bot row's long press: Pin or Unpin, where its host keeps pins. */
  const botLongPress = (
    item: Worktree,
    view: WorktreeRowView,
    isReadOnly: boolean
  ): (() => void) | undefined =>
    (view.botFacts && botActions.actionsFor(item.displayName, view.botFacts, isReadOnly)) ??
    undefined
  return {
    header,
    footer,
    groupRow,
    toggleBot,
    botLongPress,
    sheets: (
      <>
        {groupEditor.sheets}
        {botActions.sheet}
      </>
    )
  }
}
