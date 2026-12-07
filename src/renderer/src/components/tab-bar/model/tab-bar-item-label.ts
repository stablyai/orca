import {
  projectedStructuredChatTabSavedName,
  type StructuredChatTabNames
} from '@/runtime/native-chat/naming/structured-chat-tab-name'
import { structuredChatDisplayName } from '../../../../../shared/agent-session/view/structured-chat-row-name'
import type { TabBarItem } from './tab-bar-item-model'
import {
  applyPlainShellDisambiguation,
  type PlainShellDisambiguatedLabel
} from '../../../../../shared/workspace-layout/tab-groups/tab-title-resolution'
import { normalizeRelativePath } from '../../../../../shared/file-access/cross-platform-path'
import { getPathDecoration } from '../../../../../shared/git/status/git-path-decoration'
import { getEditorDisplayLabel } from '@/components/editor/panel/header/editor-labels'
import { getBrowserTabLabel } from '../browser-tabs/browser-tab-label'
import { formatSimulatorTabLabel } from '@/lib/simulator/tabs/simulator-tab-label'
import type { Translate } from '@/i18n/use-translate'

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
    return savedName ?? item.data.label
  }
  if (item.type === 'room') {
    return item.data.customLabel ?? item.data.label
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
    terminalDisambiguation
  }: {
    generatedTitlesEnabled: boolean
    isExpanded: boolean
    status?: string | null
    chatNames: StructuredChatTabNames
    terminalDisambiguation?: PlainShellDisambiguatedLabel
  },
  t?: Translate
): string {
  const label = tabItemLabel(
    item,
    generatedTitlesEnabled,
    item.type === 'agent-session'
      ? projectedStructuredChatTabSavedName(item.data, chatNames)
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
  statusByRelativePath: Map<string, string>,
  chatNames: StructuredChatTabNames,
  t?: Translate,
  disambiguatedTerminalTitles?: ReadonlyMap<string, PlainShellDisambiguatedLabel>
): string {
  return items
    .map((item) =>
      getTabLayoutSignature(
        item,
        {
          generatedTitlesEnabled,
          chatNames,
          isExpanded: expandedPaneByTabId[item.id] === true,
          status:
            item.type === 'editor'
              ? getPathDecoration(
                  statusByRelativePath,
                  normalizeRelativePath(item.data.relativePath)
                )
              : null,
          terminalDisambiguation:
            item.type === 'terminal' ? disambiguatedTerminalTitles?.get(item.id) : undefined
        },
        t
      )
    )
    .join('\u001f')
}
