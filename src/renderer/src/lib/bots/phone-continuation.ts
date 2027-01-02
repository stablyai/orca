import { useSyncExternalStore } from 'react'
import type { Bot } from '#shared/bot-types'
import { folderWorkspaceKey, parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { activateStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { sharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { useAppStore } from '@/store'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import { botHostTarget, botRefKey, type BotRef } from '../bot-hosts'

type PhoneContinuationOffer = {
  botKey: string
  workspaceId: string
  tabId: string
  sessionId: string
  title: string
  selectedAt: number
  fromActiveTabId: string
  fromActiveSessionId?: string
}

let currentOffer: PhoneContinuationOffer | null = null
let requestSeq = 0
const dismissedKeys = new Set<string>()
const pendingPickByWorktree = new Map<string, Promise<unknown>>()
const pendingPickSeqByWorktree = new Map<string, number>()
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

/** Records an explicit non-chat desktop pick on the host clock without moving any tab. */
export function recordDesktopLocalTabPick(workspaceId: string): void {
  clearPhoneContinuationForWorktree(workspaceId)
  if (parseWorkspaceKey(workspaceId)?.type !== 'folder') {
    return
  }
  const hostId = getKnownExecutionHostIdForWorktree(useAppStore.getState(), workspaceId)
  if (!hostId || sharedBotHostOf(hostId) !== null) {
    return
  }
  const seq = (pendingPickSeqByWorktree.get(workspaceId) ?? 0) + 1
  pendingPickSeqByWorktree.set(workspaceId, seq)
  try {
    const pending = callRuntimeRpc(botHostTarget(hostId), 'session.tabs.recordDesktopPick', {
      worktree: toRuntimeWorktreeSelector(workspaceId)
    })
      .catch(() => undefined)
      .finally(() => {
        if (pendingPickSeqByWorktree.get(workspaceId) === seq) {
          pendingPickByWorktree.delete(workspaceId)
        }
      })
    pendingPickByWorktree.set(workspaceId, pending)
  } catch {
    // Offline or older host: tab switch still proceeds with no error.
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

/** Marks an actually rendered offer as seen so ignoring and reopening will not repeat it. */
export function markPhoneContinuationShown(offer: PhoneContinuationOffer): void {
  dismissedKeys.add(dismissKey(offer.workspaceId, offer.sessionId, offer.selectedAt))
}

function hasValidOfferContext(bot: BotRef, offer: PhoneContinuationOffer): boolean {
  if (sharedBotHostOf(bot.hostId) !== null) {
    return false
  }
  const state = useAppStore.getState()
  if (state.activeView !== 'terminal' || state.activeWorktreeId !== offer.workspaceId) {
    return false
  }
  const currentActiveTab = selectActiveTabForWorktree(state, offer.workspaceId)
  if (!currentActiveTab || currentActiveTab.id !== offer.fromActiveTabId) {
    return false
  }
  return (state.unifiedTabsByWorktree[offer.workspaceId] ?? []).some(
    (candidate) =>
      candidate.id === offer.tabId &&
      candidate.contentType === 'agent-session' &&
      candidate.entityId === offer.sessionId
  )
}

/** Switches only this desktop after re-verifying the offer is still the phone's current pick. */
export async function acceptPhoneContinuation(
  bot: BotRef,
  offer: PhoneContinuationOffer
): Promise<boolean> {
  const seq = ++requestSeq
  dismissedKeys.add(dismissKey(offer.workspaceId, offer.sessionId, offer.selectedAt))
  if (currentOffer && currentOffer.botKey === botRefKey(bot)) {
    currentOffer = null
    emit()
  }
  if (!hasValidOfferContext(bot, offer)) {
    return false
  }
  const intent = watchChatOpenIntent()
  try {
    const pendingPick = pendingPickByWorktree.get(offer.workspaceId)
    if (pendingPick) {
      await pendingPick
      if (seq !== requestSeq || intent.moved()) {
        return false
      }
    }
    const activeTabId = offer.fromActiveTabId
    const latest = await callRuntimeRpc(botHostTarget(bot.hostId), 'session.tabs.phonePick', {
      worktree: toRuntimeWorktreeSelector(offer.workspaceId),
      activeTabId,
      ...(offer.fromActiveSessionId ? { activeSessionId: offer.fromActiveSessionId } : {})
    })
    if (
      intent.moved() ||
      !latest ||
      latest.sessionId !== offer.sessionId ||
      latest.selectedAt !== offer.selectedAt
    ) {
      return false
    }
    if (seq !== requestSeq || !hasValidOfferContext(bot, offer)) {
      return false
    }
  } catch {
    return false
  } finally {
    intent.stop()
  }
  // callerOnly sends both navigation:'caller' and notifyClients:false so remote hosts never move the phone.
  return activateStructuredAgentSessionTab({
    worktreeId: offer.workspaceId,
    tabId: offer.tabId,
    sessionId: offer.sessionId,
    target: botHostTarget(bot.hostId),
    callerOnly: true
  })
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
  // Never ask a teammate's shared bot host or non-home view for another person's phone selection.
  if (
    sharedBotHostOf(bot.hostId) !== null ||
    workspaceId !== folderWorkspaceKey(bot.folderWorkspaceId)
  ) {
    return
  }
  try {
    const pendingPick = pendingPickByWorktree.get(workspaceId)
    if (pendingPick) {
      await pendingPick
      if (seq !== requestSeq) {
        return
      }
    }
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
    const fromActiveSessionId =
      activeSessionId ??
      (currentActiveTab.contentType === 'agent-session' ? currentActiveTab.entityId : undefined)
    currentOffer = {
      botKey,
      workspaceId,
      tabId: targetTab.id,
      sessionId: pick.sessionId,
      title: pick.title,
      selectedAt: pick.selectedAt,
      fromActiveTabId: activeTabId,
      ...(fromActiveSessionId ? { fromActiveSessionId } : {})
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
  const ownHomeKey = folderWorkspaceKey(bot.folderWorkspaceId)
  const homeWorkspaceId = workspaceId ?? ownHomeKey
  const matches =
    offer !== null &&
    offer.botKey === botKey &&
    offer.workspaceId === homeWorkspaceId &&
    homeWorkspaceId === ownHomeKey &&
    sharedBotHostOf(bot.hostId) === null
  const offerTabId = matches ? offer.tabId : null
  const fromActiveTabId = matches ? offer.fromActiveTabId : null
  const valid = useAppStoreFieldsWhen(
    matches,
    ['activeGroupIdByWorktree', 'groupsByWorktree', 'unifiedTabsByWorktree'],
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
  pendingPickByWorktree.clear()
  pendingPickSeqByWorktree.clear()
  listeners.clear()
}
