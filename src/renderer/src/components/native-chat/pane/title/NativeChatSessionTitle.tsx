import './native-chat-session-title.css'
import { memo, useState } from 'react'
import { ForkMarkedName } from '@/components/native-chat/fork/ForkMarkedName'
import { chatTabLabel, tabDisplayTitle } from '@/components/tab-bar/model/tab-bar-item-label'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useStructuredChatTabNaming } from '@/runtime/native-chat/naming/structured-conversation-name'
import {
  useLiveRuntimePaneTitles,
  useLiveTabLabel,
  useLiveTerminalTabTitle
} from '@/store/keyed-subscriptions/use-keyed-store-hooks'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import {
  aiVaultTitleOfSession,
  sameAiVaultSessionTitle
} from '../../../../../../shared/ai-vault/contracts/ai-vault-session-title'
import { resolveTerminalDisplayLabel } from '../../../../../../shared/workspace-layout/tab-groups/terminal-display-label'
import { useNativeChatTabOwnerWorktreeId } from '../ownership/use-native-chat-tab-owner'

/** The tab's title, floating over its conversation: tabs in a full strip truncate it.
 *  `tabId` is the chat's tab, or the terminal tab a chat covers. A leaf with its own subscriptions,
 *  so streaming never reaches it. */
export const NativeChatSessionTitle = memo(function NativeChatSessionTitle({
  tabId,
  paneId,
  agent,
  sessionId,
  belowPaneHeader = false
}: {
  tabId: string
  /** With the agent and session, names the covered pane when its terminal tab is split. */
  paneId?: number
  agent?: string
  sessionId?: string | null
  /** A terminal's pane header covers the top of the chat over it. */
  belowPaneHeader?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const worktreeId = useNativeChatTabOwnerWorktreeId(tabId)
  const tab = useAppStoreEntry('unifiedTabsByWorktree', worktreeId, (tabs) =>
    tabs?.find(
      (entry) =>
        entry.id === tabId || (entry.contentType === 'terminal' && entry.entityId === tabId)
    )
  )
  const terminalTab = useAppStoreEntry('tabsByWorktree', worktreeId, (tabs) =>
    tabs?.find((entry) => entry.id === tabId)
  )
  const generatedTitlesEnabled = useAppStoreKey(
    'settings',
    (settings) => settings?.tabAutoGenerateTitle === true
  )
  const chatTab = tab?.contentType === 'agent-session' ? tab : undefined
  const naming = useStructuredChatTabNaming(chatTab)
  const chatLabel = useLiveTabLabel(chatTab?.id, chatTab?.label ?? '')
  const terminalTitle = useLiveTerminalTabTitle(terminalTab?.id, terminalTab?.title ?? '')
  const coveredTabId = paneId === undefined ? null : tabId
  const split = useAppStoreEntry(
    'terminalLayoutsByTabId',
    coveredTabId,
    (layout) => layout?.root?.type === 'split'
  )
  const paneTitles = useLiveRuntimePaneTitles(
    coveredTabId,
    useAppStoreEntry('runtimePaneTitlesByTabId', coveredTabId)
  )
  // The tab's one session title follows the focused pane: hold this chat's while another has focus.
  const ownSessionTitle = aiVaultTitleOfSession(
    tab?.aiVaultTitle ?? terminalTab?.aiVaultTitle,
    agent,
    sessionId ?? undefined
  )
  const [heldSessionTitle, setHeldSessionTitle] = useState(ownSessionTitle)
  if (ownSessionTitle && !sameAiVaultSessionTitle(ownSessionTitle, heldSessionTitle)) {
    setHeldSessionTitle(ownSessionTitle)
  }
  if (!tab) {
    return null
  }
  // A split tab is titled after its focused pane, so only names that are this chat's own apply.
  const paneNames =
    split && paneId !== undefined
      ? {
          title: paneTitles[paneId] ?? '',
          aiVaultTitle:
            ownSessionTitle ??
            aiVaultTitleOfSession(heldSessionTitle, agent, sessionId ?? undefined),
          quickCommandLabel: null,
          generatedTitle: null,
          generatedLabel: null
        }
      : null
  // As the tab draws it: a name the user typed keeps its glyphs.
  const showsUserName = Boolean(naming.userNamed && naming.name)
  const title = chatTab
    ? tabDisplayTitle(
        showsUserName ? null : chatTab.customLabel,
        naming.name ?? chatTabLabel(chatLabel, t),
        !showsUserName
      )
    : tabDisplayTitle(
        tab.customLabel ?? terminalTab?.customTitle,
        resolveTerminalDisplayLabel({
          tab: { ...tab, ...paneNames },
          terminalTab: terminalTab ? { ...terminalTab, ...paneNames } : null,
          generatedTitlesEnabled,
          liveTitle: paneNames?.title ?? (terminalTab ? terminalTitle : undefined)
        }),
        true
      )
  if (!title) {
    return null
  }
  return (
    // Never takes the pointer: clicks, selection and scrolling reach the conversation behind.
    // Beside the pane's title actions while both fit; under them in a narrow pane.
    <div
      data-native-chat-title=""
      className={cn(
        'pointer-events-none absolute inset-x-0 z-10 flex justify-center select-none [[data-native-chat-dock-fit~=transcript]_&]:hidden',
        belowPaneHeader
          ? 'top-[calc(var(--orca-pane-title-height)+var(--spacing))] px-2'
          : 'top-2 px-28 @max-lg:top-[calc(var(--orca-pane-title-height)+var(--spacing))] @max-lg:px-2'
      )}
    >
      <span className="flex max-w-full min-w-0 rounded-full border border-border bg-popover/95 px-2 py-0.5 font-(family-name:--font-sans) text-xs font-medium text-popover-foreground shadow-xs backdrop-blur-sm">
        <span className="truncate">
          {naming.forkSourceId ? <ForkMarkedName name={title} iconMark /> : title}
        </span>
      </span>
    </div>
  )
})
