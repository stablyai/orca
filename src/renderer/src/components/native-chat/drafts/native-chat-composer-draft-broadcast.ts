// Tell other windows a draft was saved, and adopt what they saved.

import {
  hasLocalChange,
  installNativeChatDraftRecord,
  isNativeChatSetupDraft,
  notifyScope,
  reconcileRestoredImageChecks,
  records,
  type UnconfirmedDraftChange
} from './native-chat-composer-draft-memory'
import {
  adoptSavedNativeChatComposerPick,
  rememberSavedPick,
  sameNativeChatComposerTargetSelection,
  savedPicks
} from './native-chat-composer-draft-pick-merge'
import { isAgentSessionProviderSwitchReleased } from '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import {
  nativeChatComposerDraftStorage,
  parseStoredNativeChatComposerDraft,
  type NativeChatComposerTargetSelection
} from './native-chat-composer-draft-storage'

const CHANNEL_NAME = 'orca-native-chat-composer-drafts'

let channel: BroadcastChannel | null = null

/** A whole-draft write names the pick it saved, so a window with unsaved text needs no read. */
export function broadcastNativeChatComposerDraftSaved(
  scopeKey: string,
  change?: UnconfirmedDraftChange
): void {
  if (change?.savesPick) {
    const pick = change.draft?.targetSelection
    rememberSavedPick(scopeKey, pick, change.at)
    channel?.postMessage({ scopeKey, pick: pick ?? null, at: change.at })
    return
  }
  channel?.postMessage({ scopeKey })
}

function parsedPick(pick: unknown): NativeChatComposerTargetSelection | undefined {
  return parseStoredNativeChatComposerDraft({
    text: '',
    images: [],
    savedAt: 0,
    targetSelection: pick
  })?.targetSelection
}

/** Unsaved text here takes another window's newer saved pick, unless this window's own pick is
 *  newer still. */
function adoptForeignPick(
  scopeKey: string,
  pick: NativeChatComposerTargetSelection | undefined,
  at: number,
  persist: (scopeKey: string) => void
): void {
  const local = records.get(scopeKey)?.targetSelection
  const saved = savedPicks.get(scopeKey)
  if (saved && at <= saved.at) {
    return
  }
  if (
    isNativeChatSetupDraft(scopeKey) ||
    !sameNativeChatComposerTargetSelection(local, saved?.pick)
  ) {
    return
  }
  rememberSavedPick(scopeKey, pick, at)
  if (adoptSavedNativeChatComposerPick(scopeKey, pick)) {
    persist(scopeKey)
  }
}

// Adopt another window's write; with an unsaved local change, adopt only its pick.
function adoptForeignChange(message: unknown, persist: (scopeKey: string) => void): void {
  if (typeof message !== 'object' || message === null || !('scopeKey' in message)) {
    return
  }
  const { scopeKey } = message
  if (typeof scopeKey !== 'string') {
    return
  }
  // Only a pick joins unsaved local text, and drafts carry none while switching is off.
  const pickOnly = () => hasLocalChange(scopeKey) && !isAgentSessionProviderSwitchReleased()
  if (pickOnly()) {
    return
  }
  if (hasLocalChange(scopeKey) && 'pick' in message && 'at' in message) {
    const at = typeof message.at === 'number' ? message.at : 0
    adoptForeignPick(scopeKey, parsedPick(message.pick), at, persist)
    return
  }
  void nativeChatComposerDraftStorage()
    .read(scopeKey)
    .then((value) => {
      if (pickOnly()) {
        return
      }
      if (hasLocalChange(scopeKey)) {
        const saved = parseStoredNativeChatComposerDraft(value)
        adoptForeignPick(scopeKey, saved?.targetSelection, saved?.savedAt ?? 0, persist)
        return
      }
      if (isNativeChatSetupDraft(scopeKey) && value != null) {
        return
      }
      const parsed = parseStoredNativeChatComposerDraft(value)
      // An unchanged pick keeps its identity, so another window's text never re-renders the chat.
      const kept = records.get(scopeKey)?.targetSelection
      const draft =
        parsed?.targetSelection &&
        sameNativeChatComposerTargetSelection(kept, parsed.targetSelection)
          ? { ...parsed, targetSelection: kept }
          : parsed
      rememberSavedPick(scopeKey, draft?.targetSelection, draft?.savedAt ?? 0)
      if (draft) {
        reconcileRestoredImageChecks(scopeKey, draft.images, records.get(scopeKey)?.images ?? [])
        installNativeChatDraftRecord(scopeKey, draft)
      } else {
        installNativeChatDraftRecord(scopeKey)
        reconcileRestoredImageChecks(scopeKey, [])
      }
      notifyScope(scopeKey)
    })
    .catch(() => {})
}

export function installNativeChatComposerDraftChannel(persist: (scopeKey: string) => void): void {
  if (channel || typeof BroadcastChannel === 'undefined') {
    return
  }
  channel = new BroadcastChannel(CHANNEL_NAME)
  channel.onmessage = (event) => adoptForeignChange(event.data, persist)
  // Why: Node's channel (unit tests) would otherwise keep the process alive.
  if ('unref' in channel && typeof channel.unref === 'function') {
    channel.unref()
  }
}

export function resetNativeChatComposerDraftChannelForTests(): void {
  channel?.close()
  channel = null
  savedPicks.clear()
}
