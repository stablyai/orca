import { useEffect, useLayoutEffect, useRef } from 'react'
import { isLinkOpenModifier } from '@/lib/links/link-open-request'
import { botTarget, callBotRpc } from '@/lib/bot-hosts'
import { flashChatPaneRim } from '@/lib/pane-manager/pane-focus/focused-pane-rim-flash'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { openDesktopStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { sessionOpenDeps } from '@/lib/agent-session/open/session-open-deps'
import {
  botThreadOpenRevision,
  cancelPendingBotThreadOpen
} from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { focusOpenSessionInTwinRow } from '@/lib/agent-session/open/twin-row-session-focus'
import { selectFocusedChatTab } from '@/lib/focused-chat-workers'
import { isSharedBotPlaceholder } from '@/lib/shared-bot-placeholder'
import { selectWorkspaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import {
  isTabOwnedByThisWindow,
  isWorkspaceOwnedByThisWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  markItemChatReveal,
  suppressComposerFocusForItemOpen
} from '@/lib/text-input/focus/native-chat-composer-focus-intent'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { isStructuredTab } from '../../../../../../shared/agent-session/view/structured-agent-session-tab'
import { structuredAgentSessionTabId } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { Bot } from '../../../../../../shared/bot-types'
import { isBotGroupMemberSession } from '../../../../../../shared/bots/groups/bot-group'
import type { BotItemChatOpenTargetResult } from '../../../../../../shared/rpc-contract/bots-items-params'
import { openBotChatTab } from '../../chats/bot-session-open'
import { cancelBotItemQuestionOpen } from './bot-item-question-chat-target'

function shownChatTab(home: string): Tab | null {
  const state = useAppStore.getState()
  return selectWorkspaceShown(state, home) ? selectFocusedChatTab(state, home) : null
}

function opensHere(bot: Bot, session: string): boolean {
  const home = folderWorkspaceKey(bot.folderWorkspaceId)
  return (
    isWorkspaceOwnedByThisWindow(home, bot.hostId) &&
    isTabOwnedByThisWindow(home, structuredAgentSessionTabId(session), bot.hostId)
  )
}

export type ItemChatFollow = {
  cancel: () => void
  show: () => void
}

export function useItemChatFollow(
  openUid: string | null,
  showItem: (uid: string) => void
): (uid: string, follow?: ItemChatFollow) => void {
  const following = useRef<{ uid: string; follow: ItemChatFollow } | null>(null)
  useLayoutEffect(() => {
    const current = following.current
    if (current && current.uid !== openUid) {
      current.follow.cancel()
      following.current = null
    }
  }, [openUid])
  useEffect(() => () => following.current?.follow.cancel(), [])
  return (uid, follow) => {
    following.current?.follow.cancel()
    following.current = follow ? { uid, follow } : null
    showItem(uid)
    follow?.show()
  }
}

let pending: ItemChatFollow | undefined

/** A question opened after the item keeps the screen. The item still opens beside it. */
export function cancelItemChatFollow(): void {
  pending?.cancel()
}

/** Activity starts before Home can request focus for its restored chat. Panel rows only
 *  follow from another chat, so browsing items never replaces an editor or browser. */
export function beginItemChatFollow(
  bot: Bot,
  uid: string,
  activity = false
): ItemChatFollow | undefined {
  pending?.cancel()
  const home = folderWorkspaceKey(bot.folderWorkspaceId)
  if (bot.shareViewer || isSharedBotPlaceholder(bot) || (!activity && !shownChatTab(home))) {
    return undefined
  }
  const revision = botThreadOpenRevision()
  const controller = new AbortController()
  const { signal } = controller
  let target: string | undefined
  let endReveal: (() => void) | undefined
  let lookup: ReturnType<typeof watchChatOpenIntent> | undefined
  const release = suppressComposerFocusForItemOpen((id) => {
    if (lookup?.moved()) {
      return false
    }
    return target ? id === target : shownChatTab(home)?.id === id
  })
  // A refused workspace open or a declined settings dialog may never deliver the item.
  const expiry = window.setTimeout(cancel, 5000)
  function cancel(): void {
    endReveal?.()
    finish()
  }
  function finish(): void {
    window.clearTimeout(expiry)
    controller.abort()
    release()
    if (pending === follow) {
      pending = undefined
    }
  }
  function leave(event: Event): void {
    if (
      !isLinkOpenModifier(event) &&
      event.target instanceof Element &&
      !event.target.closest('[data-right-sidebar-panel-column]')
    ) {
      cancel()
    }
  }
  for (const type of ['pointerdown', 'keydown', 'wheel']) {
    window.addEventListener(type, leave, { capture: true, passive: true, signal })
  }
  const follow = {
    cancel,
    show: () => {
      if (signal.aborted) {
        return
      }
      if (revision !== botThreadOpenRevision()) {
        return cancel()
      }
      window.clearTimeout(expiry)
      if (activity) {
        document
          .querySelector<HTMLElement>('[data-right-sidebar-panel-column] [data-bot-item-pane]')
          ?.focus({ preventScroll: true })
      }
      const stop = subscribeAppStoreKeys(
        ['rightSidebarOpen', 'rightSidebarTab', 'rightSidebarEffectiveTab'],
        () => {
          const state = useAppStore.getState()
          if (
            !state.rightSidebarOpen ||
            (state.rightSidebarEffectiveTab ?? state.rightSidebarTab) !== 'bot-activity'
          ) {
            cancel()
          }
        }
      )
      signal.addEventListener('abort', stop, { once: true })
      void place()
        .catch(() => {})
        .finally(finish)
    }
  }
  pending = follow
  return follow

  async function place(): Promise<void> {
    cancelPendingBotThreadOpen()
    const intent = watchChatOpenIntent()
    lookup = intent
    const front = selectFrontTab(useAppStore.getState())?.id
    function highlight(shown: Tab | null, session: string): void {
      if (
        !signal.aborted &&
        shown?.entityId === session &&
        structuredAgentSessionOwnerForTab(useAppStore.getState(), shown) === bot.hostId
      ) {
        flashChatPaneRim(shown.id)
      }
    }
    try {
      const { answerSessionId: session } = await callBotRpc<BotItemChatOpenTargetResult>(
        bot,
        'bots.items.chatOpenTarget',
        { item: uid, answerForBot: bot.id },
        { timeoutMs: 2000 }
      )
      const state = useAppStore.getState()
      if (
        signal.aborted ||
        intent.moved() ||
        !session ||
        isBotGroupMemberSession(session) ||
        !selectWorkspaceShown(state, home)
      ) {
        return
      }
      const current = selectFrontTab(state)
      if (current?.id !== front || !opensHere(bot, session)) {
        return
      }
      const shown = current?.worktreeId === home ? current : shownChatTab(home)
      if (shown?.entityId === session && isStructuredTab(shown)) {
        if (activity) {
          highlight(shown, session)
        }
        return
      }
      if (focusOpenSessionInTwinRow(home, session, { checkOnly: true })) {
        return
      }
      const tab = state.unifiedTabsByWorktree[home]?.find(
        (each) => each.contentType === 'agent-session' && each.entityId === session
      )
      target = tab?.id ?? structuredAgentSessionTabId(session)
      if (tab) {
        intent.navigate(() => state.focusGroup(home, tab.groupId))
      }
      // Home is already admitted and this tab belongs here. Avoid routing to a twin again.
      lookup = undefined
      const deps = sessionOpenDeps(signal)
      if (!deps) {
        return
      }
      cancelBotItemQuestionOpen()
      const activate = deps.activate
      // Focusing a newly published split can supersede the open after activation succeeds.
      deps.activate = (args) => {
        const activated = activate(args)
        if (activated && args.worktreeId === home && args.sessionId === session) {
          highlight(shownChatTab(home), session)
        }
        return activated
      }
      await openDesktopStructuredSession(
        { kind: 'history', structuredSession: { sessionId: session, workspaceId: home } },
        {
          target: botTarget(bot),
          deps,
          allowPairedRedirect: false,
          retry: () => openBotChatTab(bot, session)
        }
      )
    } finally {
      const shown = shownChatTab(home)
      if (
        !signal.aborted &&
        shown &&
        (target ? shown.id === target : activity && !intent.moved())
      ) {
        endReveal = markItemChatReveal(shown.id)
      }
      intent.stop()
    }
  }
}
