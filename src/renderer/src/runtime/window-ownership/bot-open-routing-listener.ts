import { findBotGroupRoom } from '../../../../shared/bots/bot-group'
import { readBotGroupsOnHost } from '@/lib/bot-group-catalog-snapshot'
import { refreshBotHostGroups } from '@/lib/bot-group-list'
import { openBotGroupRoom } from '@/lib/bot-group-catalog'
import { botGroupRoomLabel } from '@/lib/bot-group-room-label'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { receiveReviewOpen } from '@/lib/workspace/ownership/review-bot-open'
import { toast } from 'sonner'
import { structuredAgentSessionTabId } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import type { BotOpenRequest } from '../../../../shared/window-ownership/bot-open-request'
import {
  workspaceIdentityOf,
  type WindowWorkspaceRef
} from '../../../../shared/window-ownership/window-claims'
import { translate } from '@/i18n/i18n'
import { botErrorMessage } from '@/components/bots/bot-presentation'
import {
  openReviewedBotChat,
  openBotChatTab,
  startAndOpenBotChat
} from '@/components/bots/bot-session-open'
import { openBotConnectorsTab, openBotSettings } from '@/components/bots/bot-settings-open'
import { findBotByWorkspace } from '@/components/bots/bot-workspace'
import { openBotItem, openBotItemNumber } from '@/components/bots/items/bot-item-open'
import {
  openRoutedBotItemFile,
  showBotItemFileOpenFailedToast
} from '@/components/bots/items/bot-item-file-open'
import { botOfHomeWorkspace, isBotHome } from '../../../../shared/bots/bot-homes'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { openOwnedHttpLink } from '@/lib/browser/navigation/http-link-routing'
import { showBrowserOpenFailure } from '@/lib/browser/workspace/workspace-browser-open-failure-toast'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import { beginPdfReaderIntent } from '@/components/editor/pdf/pdf-reader-intent'
import { fetchBotHomeFolders, sayBotItemNotOpened } from '@/lib/bot-link-open'
import { requestNativeChatComposerFocus } from '@/components/native-chat/composer/focus/native-chat-composer-focus-intent'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/drafts/native-chat-draft-scope'
import { appendNativeChatDraftCache } from '@/components/native-chat/drafts/native-chat-draft-views'
import { targetBotLinkItem } from '@/lib/agent-session/open/bot-link-item-target'
import { openBotHome, readHostBots, startBotSession } from '@/lib/bot-catalog'
import { resolveTargetBot } from './bot-open-target'
import { waitForWorkspaceSessionReady } from '@/lib/workspace/activation/worktree-agent-activation-gate'
import { runFromOwnerRouting } from '@/lib/workspace/ownership/route-bot-open'
import {
  claimWindowItem,
  hasWindowOwnershipSnapshotHydrated,
  isWorkspaceOwnedByThisWindow,
  waitForInitialOwnershipSync
} from '@/lib/workspace/ownership/window-ownership-client'
import { formatBotClaimRefusal, moveFailedMessage } from './window-ownership-toast-labels'
import { useAppStore } from '@/store/index'

async function openDecision(request: BotOpenRequest, signal?: AbortSignal): Promise<boolean> {
  const { target } = request
  if (target.kind === 'groupRoom') {
    cancelPendingBotThreadOpen()
    const intent = watchChatOpenIntent()
    try {
      const find = () => findBotGroupRoom(readBotGroupsOnHost(request.hostId) ?? [], target.roomId)
      if (!find()) {
        await refreshBotHostGroups(request.hostId)
      }
      const room = find()
      if (
        !room ||
        room.group.id !== request.botId ||
        folderWorkspaceKey(room.group.folderWorkspaceId) !== request.homeWorkspaceKey ||
        signal?.aborted ||
        intent.moved()
      ) {
        return false
      }
      const label = botGroupRoomLabel(room.group, room.threadId)
      const current = () => !intent.moved()
      return await openBotGroupRoom(room.group, target.roomId, label, current, signal, 'shown')
    } finally {
      intent.stop()
    }
  }
  const bot = await resolveTargetBot(request)
  const home = request.homeWorkspaceKey
  if (!bot || signal?.aborted || folderWorkspaceKey(bot.folderWorkspaceId) !== home) {
    return false
  }
  if (target.kind === 'chat') {
    return runFromOwnerRouting(() => openReviewedBotChat(bot, target.sessionId, signal))
  }
  if (target.kind !== 'needsYou' && target.kind !== 'item') {
    return false
  }
  const host = bot.hostId
  const state = useAppStore.getState()
  if (host !== LOCAL_EXECUTION_HOST_ID && !state.getKnownWorktreeById(home, host)) {
    await fetchBotHomeFolders(bot).catch(() => {})
  }
  const reveal =
    target.kind === 'item'
      ? () => openBotItem(bot, target.uid)
      : (await import('@/components/bots/BotHoverNeedsYou')).revealBotHome
  if (signal?.aborted || !runFromOwnerRouting(() => openBotHome(bot))) {
    return false
  }
  runFromOwnerRouting(reveal)
  return true
}

/** Apply an owner-routed bot open locally without bouncing it back to main. */
export async function applyBotOpenRequest(request: BotOpenRequest): Promise<void> {
  const { target } = request
  if (request.reviewId) {
    return receiveReviewOpen(request.reviewId, (signal) => openDecision(request, signal))
  }
  if (target.kind === 'groupRoom' || target.kind === 'needsYou') {
    await openDecision(request)
    return
  }
  if (target.kind === 'file' || target.kind === 'web') {
    const failed = () =>
      target.kind === 'file'
        ? showBotItemFileOpenFailedToast(target.path)
        : showBrowserOpenFailure(null)
    const isCurrent = beginLinkOpenRequest(request.pdfPageSourceTurn)
    const pdfReaderIntent =
      target.kind === 'file' && target.pdfPage ? beginPdfReaderIntent(isCurrent) : undefined
    const ready = await waitForWorkspaceSessionReady()
    const bot = ready && isCurrent() ? await resolveTargetBot(request) : null
    if (!isCurrent() || !bot) {
      pdfReaderIntent?.dispose()
      return isCurrent() ? failed() : undefined
    }
    if (target.kind === 'web' && !hasWindowOwnershipSnapshotHydrated()) {
      await waitForInitialOwnershipSync()
      if (!isCurrent()) {
        return
      }
    }
    const findHome = () =>
      selectFolderWorkspaces(useAppStore.getState()).find(
        (folder) => !folder.connectionId && isBotHome(folder, bot)
      )
    let home = findHome()
    // Startup skips paired host catalogs. Only fetch the host that owns this link.
    if (!home && request.hostId !== LOCAL_EXECUTION_HOST_ID) {
      await fetchBotHomeFolders(bot).catch(() => {})
      if (!isCurrent()) {
        pdfReaderIntent?.dispose()
        return
      }
      home = findHome()
    }
    if (!home) {
      pdfReaderIntent?.dispose()
      return failed()
    }
    if (target.kind === 'web') {
      const { homeWorkspaceKey: worktreeId, hostId } = request
      const host = parseExecutionHostId(hostId)
      if (
        !host ||
        (host.kind !== 'local' && host.kind !== 'runtime') ||
        folderWorkspaceKey(home.id) !== worktreeId ||
        !readHostBots(hostId).some(
          (current) => current.id === bot.id && isBotHome(home, current)
        ) ||
        !isWorkspaceOwnedByThisWindow(worktreeId, hostId)
      ) {
        return failed()
      }
      const destination = openOwnedHttpLink(target.url, {
        worktreeId,
        sourceOwner:
          host.kind === 'runtime'
            ? { kind: 'runtime', runtimeEnvironmentId: host.environmentId }
            : { kind: 'local' },
        forceInApp: true,
        allowRemoteInApp: true,
        linkContext: {
          linkIntent: { workspaceId: worktreeId, hostId, sourceTabId: '' },
          isCurrentRequest: isCurrent
        }
      })
      if (destination === 'none') {
        failed()
      }
      return
    }
    runFromOwnerRouting(() =>
      openRoutedBotItemFile(bot, target, home.folderPath, pdfReaderIntent, request.pdfPageHandle)
    )
    return
  }
  if (target.kind === 'home' || target.kind === 'item') {
    // A window main just opened takes this at boot, before the home's folder is in the store.
    await waitForWorkspaceSessionReady()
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
    case 'home':
    case 'item':
      if (runFromOwnerRouting(() => openBotHome(bot)) && target.kind === 'item') {
        runFromOwnerRouting(() => openBotItem(bot, target.uid))
      }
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
    case 'people':
      runFromOwnerRouting(() => {
        if (openBotHome(bot)) {
          const store = useAppStore.getState()
          store.setRightSidebarTab('bot-people')
          store.setRightSidebarOpen(true)
        }
      })
  }
}

export async function handleMoveRemoteFolderToNewWindow(ref: WindowWorkspaceRef): Promise<void> {
  const ownerId =
    findBotByWorkspace(readHostBots(ref.hostId), ref.workspaceKey, ref.hostId)?.id ??
    botOfHomeWorkspace(readBotGroupsOnHost(ref.hostId) ?? [], ref.workspaceKey)?.id ??
    null
  const claim = ownerId
    ? ({
        kind: 'bot',
        hostId: ref.hostId,
        homeWorkspaceKey: ref.workspaceKey,
        botId: ownerId
      } as const)
    : ({ kind: 'workspace', hostId: ref.hostId, workspaceKey: ref.workspaceKey } as const)
  const workspaceIdentity = workspaceIdentityOf(ref.hostId, ref.workspaceKey)
  try {
    const result = await claimWindowItem(claim, 'new-window', { select: true })
    // commit_failed already emits ownership:moveFailed inside the commit rollback.
    if (!result.ok && result.code !== 'commit_failed') {
      toast.error(
        ownerId
          ? formatBotClaimRefusal(result.code)
          : moveFailedMessage({
              workspaces: [workspaceIdentity],
              targetWindowKey: '',
              reason: result.code
            })
      )
    }
  } catch {
    toast.error(
      ownerId
        ? translate('bots.windowMenu.failed', 'Could not open bot in a new window.')
        : moveFailedMessage({
            workspaces: [workspaceIdentity],
            targetWindowKey: '',
            reason: 'target_failed'
          })
    )
  }
}
