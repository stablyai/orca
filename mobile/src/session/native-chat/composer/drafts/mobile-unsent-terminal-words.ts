import { appendReturnedDraftText } from '../../../../../../src/shared/native-chat/input/drafts/returned-draft-text'
import type { MobileSessionTab } from '../../../tabs/mobile-session-tabs'
import { MOVED_TERMINAL_WAIT_MS } from '../../../tabs/pending-session-selection'
import { mobileNativeChatScopeKey } from '../../conversation/mobile-native-chat-scope-key'
import { readMobileNativeChatOfflineSends } from '../delivery/mobile-native-chat-offline-sends'
import { hasMobileNativeChatDraftDestination } from './mobile-native-chat-draft-inputs'
import {
  flushMobileNativeChatDraftSave,
  loadMobileNativeChatDrafts
} from './mobile-native-chat-draft-persistence'
import { moveMobileNativeChatTabDraft } from './mobile-native-chat-draft-move'
import {
  closeMobileNativeChatTabDraft,
  readMobileNativeChatDraftText,
  setMobileNativeChatDraftText
} from './mobile-native-chat-draft-store'
import {
  forgetKeptUnsentScope,
  keptUnsentKeys,
  keptUnsentTabId,
  noteKeptUnsentScope
} from './mobile-kept-unsent-tab-id'

const scopeOf = (hostId: string, worktreeId: string, tabId: string): string =>
  mobileNativeChatScopeKey(hostId, worktreeId, tabId)!

const hasUnsent = (scope: string): boolean =>
  hasMobileNativeChatDraftDestination(scope) || readMobileNativeChatOfflineSends(scope).length > 0

/** One save holds both sides, so a write that fails leaves the draft saved where it was. */
function moveUnsent(from: string, to: string): void {
  if (hasUnsent(from)) {
    moveMobileNativeChatTabDraft(from, to)
    noteKeptUnsentScope(to)
  }
  forgetKeptUnsentScope(from)
}

// Words whose terminal may still take them back: a tab list must not put them in a composer yet.
const held = new Set<string>()

export type HeldTerminalWords = {
  /** False unless storage has every word seen so far; a line that reads empty takes none back. */
  keep: (words: string) => Promise<boolean>
  /** The terminal stays: words its line still shows need no copy, the rest go to its composer. */
  stay: (line: string | null) => void
  /** The terminal closed: its words and its composer's draft wait for this chat, or for the one
   *  that shows its conversation. */
  leave: (sessionId?: string) => void
  /** Nobody can say which: the words alone wait for the conversation's chat. */
  wait: () => void
}

/** Saves words typed in a terminal before anything there is cleared or closed. `key` is the
 *  terminal's tab, or the conversation that outlives it. */
export function holdTerminalWords(
  hostId: string,
  worktreeId: string,
  tabId: string,
  key = tabId
): HeldTerminalWords {
  const scope = scopeOf(hostId, worktreeId, keptUnsentTabId(key))
  const tabScope = scopeOf(hostId, worktreeId, tabId)
  let before = ''
  let kept = ''
  held.add(scope)
  return {
    keep: async (words) => {
      if (words && words !== kept) {
        if (!(await loadMobileNativeChatDrafts(hostId, worktreeId).catch(() => false))) {
          return false
        }
        // Only a line that still has the saved words takes their place.
        if (!kept || !words.includes(kept)) {
          before = readMobileNativeChatDraftText(scope)
        }
        setMobileNativeChatDraftText(scope, appendReturnedDraftText(before, words))
        noteKeptUnsentScope(scope)
        kept = words
      }
      return (
        !kept ||
        flushMobileNativeChatDraftSave(scope, readMobileNativeChatDraftText(scope)).catch(
          () => false
        )
      )
    },
    stay: (line) => {
      held.delete(scope)
      if (kept && line?.includes(kept)) {
        setMobileNativeChatDraftText(scope, before)
        if (!before) {
          closeMobileNativeChatTabDraft(scope)
        }
      }
      moveUnsent(scope, tabScope)
    },
    leave: (sessionId) => {
      held.delete(scope)
      moveUnsent(tabScope, scope)
      if (sessionId) {
        moveUnsent(scope, scopeOf(hostId, worktreeId, keptUnsentTabId(sessionId)))
      }
    },
    wait: () => {
      held.delete(scope)
    }
  }
}

type ListedTab = Pick<MobileSessionTab, 'type' | 'id'> &
  Partial<
    Pick<Extract<MobileSessionTab, { type: 'agent-session' }>, 'conversationId' | 'sessionId'> &
      Pick<Extract<MobileSessionTab, { type: 'terminal' }>, 'agentStatus' | 'nativeChatIdentity'>
  >

/** Gives kept words to the tab that shows their terminal or chat, also after a restart. */
export async function deliverTerminalWords(
  hostId: string,
  worktreeId: string,
  tabs: readonly ListedTab[]
): Promise<void> {
  if (!(await loadMobileNativeChatDrafts(hostId, worktreeId).catch(() => false))) {
    return
  }
  for (const [scope, key] of keptUnsentKeys(hostId, worktreeId)) {
    const tab = tabs.find((listed) =>
      listed.type === 'agent-session'
        ? listed.sessionId === key || listed.conversationId === key
        : listed.type === 'terminal' && listed.id === key
    )
    if (tab && !held.has(scope)) {
      moveUnsent(scope, scopeOf(hostId, worktreeId, tab.id))
    }
  }
}

/** Terminals with a draft that went, maybe because another device moved them to a chat. */
const gone = new Map<
  string,
  { conversationId: string; until: number; otherTabs: ReadonlySet<string> }
>()

/** Hands a gone terminal's draft to the chat that opened in its place, never to a tab that was
 *  already there; returns the terminals still waiting for theirs. */
export function followMovedTerminalDrafts(
  hostId: string,
  worktreeId: string,
  before: readonly ListedTab[],
  after: readonly ListedTab[]
): string[] {
  const prefix = `${hostId}\0${worktreeId}\0`
  const listed = new Set(after.map((tab) => tab.id))
  for (const tab of before) {
    if (tab.type !== 'terminal' || listed.has(tab.id)) {
      continue
    }
    const conversationId = tab.agentStatus?.providerSession?.id ?? tab.nativeChatIdentity?.sessionId
    const scope = scopeOf(hostId, worktreeId, tab.id)
    if (conversationId && hasUnsent(scope)) {
      const otherTabs = new Set(before.map((other) => other.id))
      gone.set(scope, { conversationId, until: Date.now() + MOVED_TERMINAL_WAIT_MS, otherTabs })
    }
  }
  const waiting: string[] = []
  for (const [scope, { conversationId, until, otherTabs }] of gone) {
    if (!scope.startsWith(prefix)) {
      continue
    }
    const tabId = scope.slice(prefix.length)
    const chat = after.find(
      (tab) =>
        tab.type === 'agent-session' &&
        tab.conversationId === conversationId &&
        !otherTabs.has(tab.id)
    )
    if (chat) {
      moveMobileNativeChatTabDraft(scope, scopeOf(hostId, worktreeId, chat.id))
    }
    if (chat || listed.has(tabId) || Date.now() > until) {
      gone.delete(scope)
    } else {
      waiting.push(tabId)
    }
  }
  return waiting
}
