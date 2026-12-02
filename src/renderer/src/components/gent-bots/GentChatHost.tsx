import { Activity, Suspense, useMemo } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useAppStore } from '@/store'
import {
  structuredAgentSessionOwnerForTab,
  structuredAgentSessionTargetForHost
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { ActivityPortalContainer } from '@/components/ui/activity-portal-container'
import { NativeChatComposerEditorOwner } from '@/components/native-chat/composer/editor/native-chat-composer-editor-owner'
import { NativeChatHostOutageOwner } from '@/components/native-chat/host-access/native-chat-host-outage-owner'
import { NativeChatPaneLifetime } from '@/components/native-chat/pane/ownership/native-chat-pane-lifetime'
import { NativeChatViewTabContext } from '@/components/native-chat/pane/ownership/native-chat-view-memory'
import { BotHomeChat } from '@/components/bots/BotHomeChat'
import type { Bot } from '../../../../shared/bot-types'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { isBotHomeTab, isHostedBotChatTab } from '../../../../shared/bots/bot-home-tab'
import { isStructuredTab } from '../../../../shared/agent-session/view/structured-agent-session-tab'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'

const NativeChatView = lazy(() => import('@/components/native-chat/NativeChatView'))

const NO_TABS: readonly Tab[] = []

/**
 * The bot's Home chat on the Gent Bots screen. Same owner stack as the workspace overlay layer, minus its
 * retained-pane positioning. Never report this tab to chatViewRetention: the overlay layer would mount it too.
 */
export function GentChatHost({ bot }: { bot: Bot }): React.JSX.Element {
  const workspaceId = folderWorkspaceKey(bot.folderWorkspaceId)
  const tab = useAppStore((state) =>
    (state.unifiedTabsByWorktree[workspaceId] ?? NO_TABS).find(
      (entry) =>
        !entry.isPreview &&
        isHostedBotChatTab(entry, bot) &&
        isBotHomeTab(entry, bot) &&
        isStructuredTab(entry)
    )
  )
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <BotHomeChat workspaceId={workspaceId} />
      {tab?.agentSessionAgent ? (
        <GentChatSession key={tab.id} tab={tab} agent={tab.agentSessionAgent} />
      ) : (
        // BotHomeChat is asking the host for the Home chat; it lands in the tabs within a second.
        <div className="gent-bots-chat-empty" role="status">
          Opening {bot.name}’s chat…
        </div>
      )}
    </div>
  )
}

function GentChatSession({
  tab,
  agent
}: {
  tab: Tab
  agent: NonNullable<Tab['agentSessionAgent']>
}): React.JSX.Element | null {
  const owner = useAppStore((state) => structuredAgentSessionOwnerForTab(state, tab))
  const target = useMemo(() => structuredAgentSessionTargetForHost(owner), [owner])
  const viewTab = useMemo(
    () => ({ tabId: tab.id, worktreeId: tab.worktreeId, conversation: `${owner}:${tab.entityId}` }),
    [tab.id, tab.worktreeId, owner, tab.entityId]
  )
  if (!target) {
    return null
  }
  return (
    <NativeChatViewTabContext value={viewTab}>
      <NativeChatPaneLifetime key={`${owner}:${tab.entityId}`} isVisible>
        <NativeChatHostOutageOwner target={target}>
          <NativeChatComposerEditorOwner>
            <ActivityPortalContainer visible>
              <Activity mode="visible">
                <Suspense fallback={null}>
                  <NativeChatView
                    mode="structured"
                    tabId={tab.id}
                    groupId={tab.groupId}
                    sessionId={tab.entityId}
                    agent={agent}
                    isVisible
                    isFocusedGroup
                    target={target}
                  />
                </Suspense>
              </Activity>
            </ActivityPortalContainer>
          </NativeChatComposerEditorOwner>
        </NativeChatHostOutageOwner>
      </NativeChatPaneLifetime>
    </NativeChatViewTabContext>
  )
}
