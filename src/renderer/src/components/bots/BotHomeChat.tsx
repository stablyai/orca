import { useEffect, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { openBotChat } from '@/lib/bot-catalog'
import { useWorkspaceAgent } from './bot-workspace'
import { botErrorMessage } from './bot-presentation'
import { readAgentSessionErrorRefusal } from '../../../../shared/agent-session/failures/agent-session-write-failure'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useAgentHomeDetection } from '@/lib/agent-session/launch/inventory/useAgentHomeDetection'
import { useAgentDetectionTargetForWorktree } from '@/lib/agent-session/launch/inventory/useAgentDetectionTarget'
import { isBotHomeTab, isHostedBotChatTab } from '../../../../shared/bots/bot-home-tab'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { revealSharedBotChat } from '@/lib/agent-session/open/shared-bot-chat-open'
import { useBotHostDown } from '@/lib/bot-host-views'
import { hostlessChatsAreLocal } from '@/lib/workspace/ownership/recorded-workspace-owner'
import {
  isBotViewWindow,
  isWorkspaceOwnedByThisWindow,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { openBotViewChatTab } from '@/lib/bot-view/bot-view-local-tabs'
import { isPersonWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import {
  hasHostSessionMirrorHydrated,
  subscribeHostSessionMirrorHydration
} from '@/runtime/web-session-tabs-sync/hydration/host-session-mirror-hydration'

function useSharedBotEnvironmentId(hostId: ExecutionHostId | null): string | null {
  return useSharedBotHostOf(hostId ?? LOCAL_EXECUTION_HOST_ID)?.environmentId ?? null
}

/** True without a host to wait for; a host's tabs count once its first mirror landed. */
function useHostSessionMirrorHydrated(environmentId: string | null, workspaceId: string): boolean {
  return useSyncExternalStore(
    subscribeHostSessionMirrorHydration,
    () => !environmentId || hasHostSessionMirrorHydrated(environmentId, workspaceId)
  )
}

/** An agent's page always has its Home tab, this account's own on a shared agent; the runtime keeps the
 *  Chat or makes a new one, e.g. after an agent change. Viewing another person's workspace never opens a Home. */
export function BotHomeChat({ workspaceId }: { workspaceId: string }): null {
  const resolved = useWorkspaceAgent(workspaceId)
  const bot = resolved?.isOwnWorkspace ? resolved.agent : null
  const botId = bot?.id ?? null
  const hostId = bot?.hostId ?? null
  const agent = bot?.agent ?? null
  // This computer's agent; another host's Home tab arrives from that host.
  const local = bot !== null && bot.hostId === LOCAL_EXECUTION_HOST_ID
  // A shared agent's Home is this window's own tab, kept in its saved session and its host's mirror.
  const sharedEnvironmentId = useSharedBotEnvironmentId(hostId)
  // Why: the Home's + menu then lists its agents on first open; a shared agent's menu never reads them.
  const detectionTarget = useAgentDetectionTargetForWorktree(workspaceId)
  useAgentHomeDetection(
    workspaceId,
    bot && sharedEnvironmentId === null ? detectionTarget : undefined
  )
  const mirrored = useHostSessionMirrorHydrated(sharedEnvironmentId, workspaceId)
  // A paired server's agent asks its host every time, which shows Home there without focus.
  const tracked = local || sharedEnvironmentId !== null
  const sessionId = tracked ? (bot?.chatSessionId ?? null) : null
  const ready = useAppStoreKey(
    'workspaceSessionReady',
    (workspaceSessionReady) => !tracked || (workspaceSessionReady && mirrored)
  )
  const botView = isBotViewWindow()
  const shown = useAppStore((state) => {
    if (!tracked && !botView) {
      return false
    }
    const tabs = state.unifiedTabsByWorktree[workspaceId] ?? []
    // In an independent bot-view window, only seed Home when the bot has no open tabs yet.
    if (botView) {
      return tabs.length > 0
    }
    const hostlessAreLocal = hostlessChatsAreLocal(state, workspaceId)
    return tabs.some(
      (tab) =>
        isHostedBotChatTab(tab, bot, hostlessAreLocal) &&
        isBotHomeTab(tab, bot) &&
        tab.agentSessionAgent === agent
    )
  })
  // Asked again once an away or connecting host is live.
  const down = useBotHostDown(hostId ?? LOCAL_EXECUTION_HOST_ID) !== null
  const ownershipSnapshot = useWindowOwnershipSnapshot()
  // Only the window that owns the bot's home ensures its Home tab (a tab window holds only side chats).
  const ownsHome =
    hostId !== null &&
    (botView || isWorkspaceOwnedByThisWindow(workspaceId, hostId, ownershipSnapshot))
  useEffect(() => {
    if (
      !botId ||
      !hostId ||
      !ownsHome ||
      !ready ||
      shown ||
      down ||
      isPersonWorkspaceKey(workspaceId)
    ) {
      return
    }
    if (botView) {
      const botAgent = bot?.agent
      if (bot?.chatSessionId) {
        openBotViewChatTab({
          worktreeId: workspaceId,
          executionHostId: hostId,
          sessionId: bot.chatSessionId,
          agent: botAgent,
          activate: true
        })
        return
      }
      let left = false
      openBotChat({ hostId, id: botId })
        .then((opened) => {
          if (!left) {
            openBotViewChatTab({
              worktreeId: workspaceId,
              executionHostId: hostId,
              sessionId: opened,
              agent: botAgent,
              activate: true
            })
          }
        })
        .catch((error: unknown) => {
          console.error('Failed to open the bot chat:', error)
          if (readAgentSessionErrorRefusal(error)) {
            toast.error(botErrorMessage(error), { id: `bot-home-refused:${botId}` })
          }
        })
      return () => {
        left = true
      }
    }
    // Left the page meanwhile: its tab must not pull the user back.
    let left = false
    openBotChat({ hostId, id: botId })
      .then((opened) => {
        // Added, never selected: opening the agent keeps the tab this window had open.
        if (!left) {
          revealSharedBotChat({ hostId }, workspaceId, opened, { activate: false })
        }
      })
      .catch((error: unknown) => {
        console.error('Failed to open the bot chat:', error)
        // A refused Home says why once per bot; a dropped call still retries quietly on the next change.
        if (readAgentSessionErrorRefusal(error)) {
          toast.error(botErrorMessage(error), { id: `bot-home-refused:${botId}` })
        }
      })
    return () => {
      left = true
    }
  }, [
    botId,
    hostId,
    ownsHome,
    agent,
    sessionId,
    ready,
    shown,
    down,
    workspaceId,
    botView,
    bot?.agent,
    bot?.chatSessionId
  ])
  return null
}
