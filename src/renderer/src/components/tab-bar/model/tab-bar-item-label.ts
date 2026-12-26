import {
  projectedStructuredChatTabSavedName,
  type StructuredChatTabNames
} from '@/runtime/native-chat/naming/structured-chat-tab-name'
import { stripLeadingAgentTitleDecoration } from '../../../../../shared/agent-status/title/agent-title-decoration'
import { structuredChatDisplayName } from '../../../../../shared/agent-session/view/structured-chat-row-name'
import { resolveEditorTabGitStatus, type TabBarItem } from './tab-bar-item-model'
import {
  applyPlainShellDisambiguation,
  type PlainShellDisambiguatedLabel
} from '../../../../../shared/workspace-layout/tab-groups/tab-title-resolution'
import type { GitFileStatus } from '../../../../../shared/git/status/git-status-types'
import { getEditorDisplayLabel } from '@/store/slices/editor/presentation/editor-labels'
import { getBrowserTabLabel } from '../browser-tabs/browser-tab-label'
import { formatSimulatorTabLabel } from '@/lib/simulator/tabs/simulator-tab-label'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { isBotGroupThreadId, type BotGroup } from '../../../../../shared/bots/groups/bot-group'

/** A chat tab whose label arrives blank before its first message still names itself. */
export function chatTabLabel(label: string, t: Translate = translate): string {
  return label.trim() ? label : t('components.tab.bar.chatTab.newChat', 'New Chat')
}

/** The text a tab draws: a typed name as is, else the title without the glyph its agent icon repeats. */
export function tabDisplayTitle(
  customTitle: string | null | undefined,
  title: string,
  hasAgentIcon: boolean
): string {
  return customTitle ?? (hasAgentIcon ? stripLeadingAgentTitleDecoration(title) : title)
}

export function tabItemLabel(
  item: TabBarItem,
  generatedTitlesEnabled: boolean,
  savedName: string | null,
  t?: Translate,
  terminalDisambiguation?: PlainShellDisambiguatedLabel
): string {
  if (item.type === 'terminal') {
    return applyPlainShellDisambiguation(
      item.data,
      generatedTitlesEnabled,
      terminalDisambiguation,
      item.data.title
    )
  }
  if (item.type === 'browser') {
    return getBrowserTabLabel(item.data, t)
  }
  if (item.type === 'agent-session') {
    return savedName ?? chatTabLabel(item.data.label, t)
  }
  if (item.type === 'room') {
    return (
      item.data.customLabel ??
      savedName ??
      (item.data.label ||
        (isBotGroupThreadId(item.data.entityId)
          ? (t?.('bots.groups.newThreadTab', 'New thread') ??
            translate('bots.groups.newThreadTab', 'New thread'))
          : ''))
    )
  }
  if (item.type === 'simulator') {
    return formatSimulatorTabLabel(item.data.label, t)
  }
  return getEditorDisplayLabel(item.data, undefined, t)
}

/** `conversationName` is the chat's reactive host name; null when unnamed or not a chat tab. */
export function getTabDragLabel(
  item: TabBarItem,
  generatedTitlesEnabled: boolean,
  conversationName: string | null,
  t?: Translate,
  terminalDisambiguation?: PlainShellDisambiguatedLabel,
  userNamed = false
): string {
  return tabItemLabel(
    item,
    generatedTitlesEnabled,
    item.type === 'agent-session'
      ? structuredChatDisplayName(
          item.data.customLabel,
          conversationName,
          '',
          userNamed ? 'user' : undefined
        ) || null
      : null,
    t,
    terminalDisambiguation
  )
}

export function getTabLayoutSignature(
  item: TabBarItem,
  {
    generatedTitlesEnabled,
    isExpanded,
    status,
    chatNames,
    roomNames,
    terminalDisambiguation
  }: {
    generatedTitlesEnabled: boolean
    isExpanded: boolean
    status?: string | null
    chatNames: StructuredChatTabNames
    roomNames?: ReadonlyMap<string, string>
    terminalDisambiguation?: PlainShellDisambiguatedLabel
  },
  t?: Translate
): string {
  const label = tabItemLabel(
    item,
    generatedTitlesEnabled,
    item.type === 'agent-session'
      ? projectedStructuredChatTabSavedName(item.data, chatNames)
      : item.type === 'room'
        ? (roomNames?.get(item.id) ?? null)
        : null,
    t,
    terminalDisambiguation
  )
  if (item.type === 'terminal') {
    return `${item.type}:${item.id}:${item.isPinned}:${isExpanded}:${Boolean(item.data.color)}:${label}`
  }
  if (item.type === 'browser') {
    return `${item.type}:${item.id}:${item.isPinned}:${item.data.loading}:${Boolean(item.data.loadError)}:${label}`
  }
  if (item.type === 'editor') {
    return `${item.type}:${item.id}:${item.isPinned}:${item.data.isDirty}:${item.data.isPreview}:${item.data.externalMutation ?? ''}:${status ?? ''}:${label}`
  }
  return `${item.type}:${item.id}:${item.isPinned}:${label}`
}

export function buildTabStripLayoutKey(
  items: readonly TabBarItem[],
  generatedTitlesEnabled: boolean,
  expandedPaneByTabId: Record<string, boolean>,
  statusByRelativePath: Map<string, GitFileStatus>,
  chatNames: StructuredChatTabNames,
  t?: Translate,
  disambiguatedTerminalTitles?: ReadonlyMap<string, PlainShellDisambiguatedLabel>,
  roomNames?: ReadonlyMap<string, string>
): string {
  return items
    .map((item) =>
      getTabLayoutSignature(
        item,
        {
          generatedTitlesEnabled,
          chatNames,
          roomNames,
          isExpanded: expandedPaneByTabId[item.id] === true,
          status:
            item.type === 'editor'
              ? resolveEditorTabGitStatus(item.data, statusByRelativePath)
              : null,
          terminalDisambiguation:
            item.type === 'terminal' ? disambiguatedTerminalTitles?.get(item.id) : undefined
        },
        t
      )
    )
    .join('\u001f')
}

export function resolveRoomTabNames(
  orderedItems: readonly TabBarItem[],
  botGroups: readonly BotGroup[]
): Map<string, string> | undefined {
  const tabIdsByRoomId = new Map<string, string[]>()
  for (const item of orderedItems) {
    if (item.type !== 'room') {
      continue
    }
    const existing = tabIdsByRoomId.get(item.data.entityId)
    if (existing) {
      existing.push(item.id)
    } else {
      tabIdsByRoomId.set(item.data.entityId, [item.id])
    }
  }
  if (tabIdsByRoomId.size === 0) {
    return undefined
  }
  const names = new Map<string, string>()
  const assign = (roomId: string, label: string): void => {
    const ids = tabIdsByRoomId.get(roomId)
    if (!ids) {
      return
    }
    tabIdsByRoomId.delete(roomId)
    for (const id of ids) {
      names.set(id, label)
    }
  }
  let fallbackThreadLabel: string | undefined
  for (const group of botGroups) {
    if (tabIdsByRoomId.size === 0) {
      break
    }
    assign(group.id, group.name)
    if (tabIdsByRoomId.size === 0 || !group.threads) {
      continue
    }
    for (const thread of group.threads) {
      if (tabIdsByRoomId.has(thread.id)) {
        const label =
          thread.title ??
          (fallbackThreadLabel ??= translate('bots.groups.newThreadTab', 'New thread'))
        assign(thread.id, label)
        if (tabIdsByRoomId.size === 0) {
          break
        }
      }
    }
  }
  return names.size > 0 ? names : undefined
}

export function sameStringMap(
  a: ReadonlyMap<string, string> | undefined,
  b: ReadonlyMap<string, string> | undefined
): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b || a.size !== b.size) {
    return false
  }
  for (const [key, value] of a) {
    if (b.get(key) !== value) {
      return false
    }
  }
  return true
}
