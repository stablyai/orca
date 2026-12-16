import { toast } from 'sonner'
import { structuredAgentSessionTabId } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import type { BotOpenRequest } from '../../../../shared/window-ownership/bot-open-request'
import {
  workspaceIdentityOf,
  type WindowWorkspaceRef
} from '../../../../shared/window-ownership/window-claims'
import { translate } from '@/i18n/i18n'
import { botErrorMessage } from '@/components/bots/bot-presentation'
import { openBotChatTab, startAndOpenBotChat } from '@/components/bots/bot-session-open'
import { openBotConnectorsTab, openBotSettings } from '@/components/bots/bot-settings-open'
import { findBotByWorkspace } from '@/components/bots/bot-workspace'
import { openBotItem, openBotItemNumber } from '@/components/bots/items/bot-item-open'
import {
  openRoutedBotItemFile,
  showBotItemFileOpenFailedToast
} from '@/components/bots/items/bot-item-file-open'
import { isBotHome } from '../../../../shared/bots/bot-homes'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import { fetchBotHomeFolders, sayBotItemNotOpened } from '@/lib/bot-link-open'
import { requestNativeChatComposerFocus } from '@/components/native-chat/composer/focus/native-chat-composer-focus-intent'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/drafts/native-chat-draft-scope'
import { appendNativeChatDraftCache } from '@/components/native-chat/drafts/native-chat-draft-views'
import { targetBotLinkItem } from '@/lib/agent-session/open/bot-link-item-target'
import { openBotHome, readHostBots, refreshBotHost, startBotSession } from '@/lib/bot-catalog'
import { waitForWorkspaceSessionReady } from '@/lib/workspace/activation/worktree-agent-activation-gate'
import { runFromOwnerRouting } from '@/lib/workspace/ownership/route-bot-open'
import { claimWindowItem } from '@/lib/workspace/ownership/window-ownership-client'
import { formatBotClaimRefusal, moveFailedMessage } from './window-ownership-toast-labels'
import { useAppStore } from '@/store/index'

async function resolveTargetBot(request: BotOpenRequest) {
  const find = () => readHostBots(request.hostId).find((entry) => entry.id === request.botId)
  const existing = find()
  if (existing) {
    return existing
  }
  await refreshBotHost(request.hostId).catch(() => {})
  return find() ?? null
}

/** Apply an owner-routed bot open locally without bouncing it back to main. */
export async function applyBotOpenRequest(request: BotOpenRequest): Promise<void> {
  const { target } = request
  if (target.kind === 'file') {
    const isCurrent = beginLinkOpenRequest()
    const ready = await waitForWorkspaceSessionReady()
    const bot = ready && isCurrent() ? await resolveTargetBot(request) : null
    if (!isCurrent()) {
      return
    }
    if (!bot) {
      showBotItemFileOpenFailedToast(target.path)
      return
    }
    const findHome = () =>
      selectFolderWorkspaces(useAppStore.getState()).find(
        (folder) => !folder.connectionId && isBotHome(folder, bot)
      )
    let home = findHome()
    // Startup skips paired host catalogs. Only fetch the host that owns this file.
    if (!home && request.hostId !== LOCAL_EXECUTION_HOST_ID) {
      await fetchBotHomeFolders(bot).catch(() => {})
      if (!isCurrent()) {
        return
      }
      home = findHome()
    }
    if (!home) {
      showBotItemFileOpenFailedToast(target.path)
      return
    }
    runFromOwnerRouting(() => openRoutedBotItemFile(bot, target, home.folderPath))
    return
  }
  const bot = await resolveTargetBot(request)
  if (!bot) {
    return
  }
  switch (target.kind) {
    case 'chat': {
      if (target.itemId) {
        targetBotLinkItem(target.sessionId, target.itemId)
      }
      await runFromOwnerRouting(() => openBotChatTab(bot, target.sessionId))
      if (target.draft) {
        appendNativeChatDraftCache(
          structuredAgentSessionDraftScopeKey(target.sessionId),
          target.draft
        )
        requestNativeChatComposerFocus(structuredAgentSessionTabId(target.sessionId), {
          revealDraft: true
        })
      }
      return
    }
    case 'newChat':
      runFromOwnerRouting(() =>
        startAndOpenBotChat(
          bot,
          () => startBotSession(bot, { agent: bot.agent }),
          (error) => toast.error(botErrorMessage(error))
        )
      )
      return
    case 'item':
      runFromOwnerRouting(() => {
        openBotHome(bot)
        openBotItem(bot, target.uid)
      })
      return
    case 'itemNumber': {
      const outcome = await openBotItemNumber({ bot, group: false }, target.number, openBotHome, {
        always: bot,
        fromOwnerRouting: true
      })
      if (outcome !== 'opened' && outcome !== 'cancelled') {
        sayBotItemNotOpened(outcome, bot.hostId)
      }
      return
    }
    case 'settings':
      runFromOwnerRouting(() => openBotSettings(bot.id, target.place))
      return
    case 'connectors':
      runFromOwnerRouting(() => openBotConnectorsTab(bot, target.entryKey))
      return
    case 'people': {
      runFromOwnerRouting(() => {
        if (openBotHome(bot)) {
          const store = useAppStore.getState()
          store.setRightSidebarTab('bot-people')
          store.setRightSidebarOpen(true)
        }
      })
    }
  }
}

async function handleMoveRemoteFolderToNewWindow(ref: WindowWorkspaceRef): Promise<void> {
  const bot = findBotByWorkspace(readHostBots(ref.hostId), ref.workspaceKey, ref.hostId)
  const claim = bot
    ? ({
        kind: 'bot',
        hostId: ref.hostId,
        homeWorkspaceKey: ref.workspaceKey,
        botId: bot.id
      } as const)
    : ({
        kind: 'workspace',
        hostId: ref.hostId,
        workspaceKey: ref.workspaceKey
      } as const)
  try {
    const result = await claimWindowItem(claim, 'new-window', { select: true })
    // commit_failed already emits ownership:moveFailed inside the commit rollback.
    if (!result.ok && result.code !== 'commit_failed') {
      toast.error(
        bot
          ? formatBotClaimRefusal(result.code)
          : moveFailedMessage({
              workspaces: [workspaceIdentityOf(ref.hostId, ref.workspaceKey)],
              targetWindowKey: '',
              reason: result.code
            })
      )
    }
  } catch {
    toast.error(
      bot
        ? translate('bots.windowMenu.failed', 'Could not open bot in a new window.')
        : moveFailedMessage({
            workspaces: [workspaceIdentityOf(ref.hostId, ref.workspaceKey)],
            targetWindowKey: '',
            reason: 'target_failed'
          })
    )
  }
}

/** Listen in any full window for cross-window bot open requests routed by main. */
export function installBotOpenRoutingListener(unsubs: (() => void)[]): void {
  if (typeof window === 'undefined') {
    return
  }
  const onBotOpen = window.api?.ownership?.onBotOpen
  if (onBotOpen) {
    unsubs.push(
      onBotOpen((request) => {
        void applyBotOpenRequest(request)
      })
    )
  }
  const onMoveRemoteFolder = window.api?.ownership?.onMoveRemoteFolderToNewWindow
  if (onMoveRemoteFolder) {
    unsubs.push(
      onMoveRemoteFolder((ref) => {
        void handleMoveRemoteFolderToNewWindow(ref)
      })
    )
  }
  const consumePending = window.api?.ownership?.consumePendingBotOpen
  if (consumePending) {
    void consumePending()
      .then((pending) => {
        if (pending) {
          void applyBotOpenRequest(pending)
        }
      })
      .catch(() => {})
  }
}
