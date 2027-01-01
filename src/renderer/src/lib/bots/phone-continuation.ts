import { useSyncExternalStore } from 'react'
import type { Bot } from '../../../../shared/bot-types'
import { isPersonWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { activateStructuredAgentSessionTabOnOwner } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { requestNativeChatComposerFocus } from '@/lib/text-input/focus/native-chat-composer-focus-intent'
import { sharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { useAppStore } from '@/store'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import { botHostTarget, botRefKey, type BotRef } from '../bot-hosts'

export type PhoneContinuationOffer = {
  botKey: string
  workspaceId: string
  tabId: string
  sessionId: string
  title: string
  selectedAt: number
  fromActiveTabId: string
}

let currentOffer: PhoneContinuationOffer | null = null
let requestSeq = 0
const dismissedKeys = new Set<string>()
const listeners = new Set<() => void>()

const emit = (): void => {
  for (const listener of listeners) {
    listener()
  }
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const dismissKey = (workspaceId: string, sessionId: string, selectedAt: number): string =>
  `${workspaceId}\0${sessionId}\0${selectedAt}`

export function getPhoneContinuationOffer(): PhoneContinuationOffer | null {
  return currentOffer
}

export function clearPhoneContinuationForWorktree(workspaceId: string): void {
  requestSeq += 1
  if (currentOffer && currentOffer.workspaceId === workspaceId) {
    currentOffer = null
    emit()
  }
}

export function dismissPhoneContinuation(bot: BotRef): void {
  const botKey = botRefKey(bot)
  if (!currentOffer || currentOffer.botKey !== botKey) {
    return
  }
  dismissedKeys.add(
    dismissKey(currentOffer.workspaceId, currentOffer.sessionId, currentOffer.selectedAt)
  )
  currentOffer = null
  emit()
}

/** Switches only this desktop to the offered phone chat, leaving the phone untouched. */
export function acceptPhoneContinuation(bot: BotRef, offer: PhoneContinuationOffer): boolean {
  dismissedKeys.add(dismissKey(offer.workspaceId, offer.sessionId, offer.selectedAt))
  if (currentOffer && currentOffer.botKey === botRefKey(bot)) {
    currentOffer = null
    emit()
  }
  const state = useAppStore.getState()
  const tab = (state.unifiedTabsByWorktree[offer.workspaceId] ?? []).find(
    (candidate) => candidate.id === offer.tabId && candidate.contentType === 'agent-session'
  )
  if (!tab) {
    return false
  }
  state.focusGroup(offer.workspaceId, tab.groupId)
  state.activateTab(tab.id, { worktreeId: offer.workspaceId })
  state.setActiveTabType('agent-session', offer.workspaceId)
  requestNativeChatComposerFocus(tab.id)
  // callerOnly sends both navigation:'caller' and notifyClients:false so remote hosts never move the phone.
  void activateStructuredAgentSessionTabOnOwner(
    offer.workspaceId,
    offer.sessionId,
    botHostTarget(bot.hostId),
    { callerOnly: true }
  ).catch(() => undefined)
  return true
}

export async function checkPhoneContinuation(
  bot: Bot,
  workspaceId: string,
  activeTabId: string,
  activeSessionId?: string
): Promise<void> {
  const seq = ++requestSeq
  const botKey = botRefKey(bot)
  if (currentOffer !== null) {
    currentOffer = null
    emit()
  }
  // Never ask a teammate's shared bot host for another person's phone selection.
  if (sharedBotHostOf(bot.hostId) !== null || isPersonWorkspaceKey(workspaceId)) {
    return
  }
  try {
    const pick = await callRuntimeRpc(botHostTarget(bot.hostId), 'session.tabs.phonePick', {
      worktree: toRuntimeWorktreeSelector(workspaceId),
      activeTabId,
      ...(activeSessionId ? { activeSessionId } : {})
    })
    if (!pick || seq !== requestSeq) {
      return
    }
    if (dismissedKeys.has(dismissKey(workspaceId, pick.sessionId, pick.selectedAt))) {
      return
    }
    const state = useAppStore.getState()
    if (state.activeWorktreeId !== workspaceId) {
      return
    }
    const currentActiveTab = selectActiveTabForWorktree(state, workspaceId)
    if (!currentActiveTab || currentActiveTab.id !== activeTabId) {
      return
    }
    if (
      currentActiveTab.contentType === 'agent-session' &&
      currentActiveTab.entityId === pick.sessionId
    ) {
      return
    }
    const targetTab = (state.unifiedTabsByWorktree[workspaceId] ?? []).find(
      (tab) => tab.contentType === 'agent-session' && tab.entityId === pick.sessionId
    )
    if (!targetTab) {
      return
    }
    currentOffer = {
      botKey,
      workspaceId,
      tabId: targetTab.id,
      sessionId: pick.sessionId,
      title: pick.title,
      selectedAt: pick.selectedAt,
      fromActiveTabId: activeTabId
    }
    emit()
  } catch {
    // Offline, disconnected, or older host: open proceeds with no offer.
  }
}

export function usePhoneContinuation(
  bot: Bot,
  workspaceId?: string
): PhoneContinuationOffer | null {
  const offer = useSyncExternalStore(subscribe, getPhoneContinuationOffer)
  const botKey = botRefKey(bot)
  const homeWorkspaceId = workspaceId ?? folderWorkspaceKey(bot.folderWorkspaceId)
  const matches =
    offer !== null &&
    offer.botKey === botKey &&
    offer.workspaceId === homeWorkspaceId &&
    !isPersonWorkspaceKey(homeWorkspaceId) &&
    sharedBotHostOf(bot.hostId) === null
  const offerTabId = matches ? offer.tabId : null
  const fromActiveTabId = matches ? offer.fromActiveTabId : null
  const valid = useAppStoreFieldsWhen(
    matches,
    ['activeGroupIdByWorktree', 'groupsByWorktree', 'unifiedTabsByWorktree'] as const,
    (state) => {
      if (!offerTabId) {
        return false
      }
      const currentActiveTab = selectActiveTabForWorktree(state, homeWorkspaceId)
      if (!currentActiveTab || currentActiveTab.id !== fromActiveTabId) {
        return false
      }
      return (state.unifiedTabsByWorktree[homeWorkspaceId] ?? []).some(
        (tab) => tab.id === offerTabId && tab.contentType === 'agent-session'
      )
    },
    false
  )
  return matches && valid ? offer : null
}

/** Test-only reset helper for module state isolation. */
export function resetPhoneContinuationStateForTests(): void {
  currentOffer = null
  requestSeq = 0
  dismissedKeys.clear()
  listeners.clear()
}
