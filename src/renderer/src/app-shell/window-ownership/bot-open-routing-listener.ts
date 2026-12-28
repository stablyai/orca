import { readBotGroupsOnHost } from '@/lib/bot-group-catalog-snapshot'
import { receiveReviewOpen } from '@/lib/workspace/ownership/review-bot-open'
import { toast } from 'sonner'
import { structuredAgentSessionTabId } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import type { BotOpenRequest } from '../../../../shared/window-ownership/bot-open-request'
import {
  workspaceIdentityOf,
  type WindowWorkspaceRef
} from '../../../../shared/window-ownership/window-claims'
import { translate } from '@/i18n/i18n'
import { botErrorMessage } from '@/components/bots/core/bot-presentation'
import { openBotChatTab, startAndOpenBotChat } from '@/components/bots/chats/bot-session-open'
import { openBotConnectorsTab, openBotSettings } from '@/lib/bots/settings/bot-settings-open'
import { findBotByWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import {
  openBotItemNumber,
  runBotItemLinkOpen
} from '@/components/bots/items/opening/bot-item-open'
import {
  openRoutedBotItemFile,
  showBotItemFileOpenFailedToast
} from '@/components/bots/items/opening/bot-item-file-open'
import { botOfHomeWorkspace, isBotHome } from '../../../../shared/bots/workspaces/bot-homes'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { openOwnedHttpLink } from '@/lib/browser/navigation/http-link-routing'
import { showBrowserOpenFailure } from '@/lib/browser/workspace/workspace-browser-open-failure-toast'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import { fetchBotHomeFolders } from '@/app-shell/ipc-events/bot-link-open'
import { sayBotItemNotOpened } from '@/lib/bot-link-open-feedback'
import { requestNativeChatComposerFocus } from '@/lib/text-input/focus/native-chat-composer-focus-intent'
import { structuredAgentSessionDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'
import { appendNativeChatDraftCache } from '@/store/native-chat/drafts/native-chat-draft-views'
import { targetBotLinkItem } from '@/lib/agent-session/open/bot-link-item-target'
import { openBotHome, readHostBots, startBotSession } from '@/lib/bot-catalog'
import { waitForWorkspaceSessionReady } from '@/lib/workspace/activation/worktree-agent-activation-gate'
import { runFromOwnerRouting } from '@/lib/workspace/ownership/route-bot-open'
import {
  claimWindowItem,
  hasWindowOwnershipSnapshotHydrated,
  isWorkspaceOwnedByThisWindow,
  waitForInitialOwnershipSync
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  formatBotClaimRefusal,
  moveFailedMessage
} from '@/runtime/window-ownership/window-ownership-toast-labels'
import { useAppStore } from '@/store/index'
import { openRequestedBotTarget, resolveTargetBot } from './open-requested-bot-target'
import { showRoutedGroupRoom } from './routed-group-room-open'

/** Apply an owner-routed bot open locally. `order` is its place in line, taken as it arrived. */
export async function applyBotOpenRequest(
  request: BotOpenRequest,
  order?: number,
  lastInputAt?: () => number
): Promise<void> {
  const { target } = request
  if (request.reviewId) {
    return receiveReviewOpen(request.reviewId, (signal) => openRequestedBotTarget(request, signal))
  }
  if (target.kind === 'groupRoom') {
    return showRoutedGroupRoom(request, target.roomId)
  }
  if (target.kind === 'needsYou') {
    await openRequestedBotTarget(request)
    return
  }
  if (target.kind === 'file' || target.kind === 'web') {
    const failed = () =>
      target.kind === 'file'
        ? showBotItemFileOpenFailedToast(target.path)
        : showBrowserOpenFailure(null)
    const isCurrent = beginLinkOpenRequest(order)
    const ready = await waitForWorkspaceSessionReady()
    const bot = ready && isCurrent() ? await resolveTargetBot(request) : null
    if (!isCurrent()) {
      return
    }
    if (!bot) {
      return failed()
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
        return
      }
      home = findHome()
    }
    if (!home) {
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
    runFromOwnerRouting(() => openRoutedBotItemFile(bot, target, home.folderPath))
    return
  }
  if (target.kind === 'home') {
    // A window main just opened takes this at boot, before the home's folder is in the store.
    await waitForWorkspaceSessionReady()
  }
  if (target.kind === 'item') {
    const superseded = () =>
      target.forwardedClickAt !== undefined && (lastInputAt?.() ?? 0) >= target.forwardedClickAt
    const paired = request.hostId !== LOCAL_EXECUTION_HOST_ID && request.itemOpenOrder !== undefined
    const release = (): void => {
      if (paired) {
        void window.api.ownership
          ?.openBot?.({ ...request, itemOpenCancelled: true })
          .catch(() => {})
      }
    }
    if (superseded()) {
      return release()
    }
    return runBotItemLinkOpen(
      ['owner-item', request.hostId, request.homeWorkspaceKey, request.botId, target.uid],
      async (signal, openPage) => {
        // A cancelled read may not settle until much later. Release this window immediately.
        signal.addEventListener('abort', release, { once: true })
        let handled = false
        try {
          await waitForWorkspaceSessionReady()
          if (!signal.aborted && !superseded()) {
            handled = await openRequestedBotTarget(request, signal, openPage, superseded)
          }
        } finally {
          signal.removeEventListener('abort', release)
          if (!handled && !signal.aborted) {
            release()
          }
        }
      },
      {
        ignoreAutomaticSelection: true,
        // A fresh click on the same question must not join a superseded handoff.
        supersede: paired
      }
    )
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
      runFromOwnerRouting(() => openBotHome(bot))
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
      runFromOwnerRouting(() => openBotSettings(bot, target.place))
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
