import { appendReturnedDraftText } from '../../../../../../src/shared/native-chat/input/drafts/returned-draft-text'
import type { MobileSessionTab } from '../../../tabs/mobile-session-tabs'
import { mobileNativeChatScopeKey } from '../../conversation/mobile-native-chat-scope-key'
import {
  flushMobileNativeChatDraftSave,
  loadMobileNativeChatDrafts
} from './mobile-native-chat-draft-persistence'
import { moveMobileNativeChatTabDraft } from './mobile-native-chat-draft-move'
import {
  readMobileNativeChatDraftText,
  setMobileNativeChatDraftText
} from './mobile-native-chat-draft-store'
import { keptUnsentTabId } from './mobile-kept-unsent-tab-id'

const scopeOf = (hostId: string, worktreeId: string, key: string): string =>
  mobileNativeChatScopeKey(hostId, worktreeId, keptUnsentTabId(key))!

// Words whose terminal may still take them back: a snapshot must not put them in a composer yet.
const held = new Set<string>()

export type HeldTerminalWords = {
  /** Saves these words in place of an earlier call's; false unless storage has them. */
  keep: (words: string) => Promise<boolean>
  /** Forgets them if the terminal still has them; otherwise they go to the tab showing their
   *  terminal or conversation. */
  settle: (stillInTerminal: () => Promise<boolean> | boolean) => Promise<void>
}

/** Saves words typed in a terminal before anything there is cleared or closed. `key` is the
 *  terminal's tab, or the conversation that outlives it. */
export function holdTerminalWords(
  hostId: string,
  worktreeId: string,
  key: string
): HeldTerminalWords {
  const scope = scopeOf(hostId, worktreeId, key)
  let earlier: string | undefined
  held.add(scope)
  return {
    keep: async (words) => {
      if (!(await loadMobileNativeChatDrafts(hostId, worktreeId).catch(() => false))) {
        return false
      }
      earlier ??= readMobileNativeChatDraftText(scope)
      const text = words ? appendReturnedDraftText(earlier, words) : earlier
      setMobileNativeChatDraftText(scope, text)
      return text === '' || flushMobileNativeChatDraftSave(scope, text).catch(() => false)
    },
    settle: async (stillInTerminal) => {
      if ((await stillInTerminal()) && earlier !== undefined) {
        setMobileNativeChatDraftText(scope, earlier)
      }
      held.delete(scope)
    }
  }
}

type ListedTab = Pick<MobileSessionTab, 'type' | 'id'> &
  Partial<
    Pick<Extract<MobileSessionTab, { type: 'agent-session' }>, 'conversationId' | 'sessionId'> &
      Pick<Extract<MobileSessionTab, { type: 'terminal' }>, 'agentStatus' | 'nativeChatIdentity'>
  >

const conversationOf = (tab: ListedTab): string | null | undefined =>
  tab.type === 'terminal'
    ? (tab.agentStatus?.providerSession?.id ?? tab.nativeChatIdentity?.sessionId)
    : undefined

/** Keeps what was unsent in terminals that went under their conversations, for the chats that take
 *  them over, whichever device moved them. */
export function keepClosedTerminalDrafts(
  hostId: string,
  worktreeId: string,
  before: readonly MobileSessionTab[],
  after: readonly MobileSessionTab[]
): void {
  const listed = new Set(after.map((tab) => tab.id))
  for (const tab of before) {
    const conversation = listed.has(tab.id) ? undefined : conversationOf(tab)
    if (conversation) {
      const to = scopeOf(hostId, worktreeId, conversation)
      moveMobileNativeChatTabDraft(scopeOf(hostId, worktreeId, tab.id), to)
      moveMobileNativeChatTabDraft(mobileNativeChatScopeKey(hostId, worktreeId, tab.id)!, to)
    }
  }
}

/** For a chat that started afresh, which only its own id names. */
export function rekeyKeptWords(hostId: string, worktreeId: string, from: string, to: string): void {
  moveMobileNativeChatTabDraft(scopeOf(hostId, worktreeId, from), scopeOf(hostId, worktreeId, to))
}

/** Gives kept words to the tab that shows their terminal or conversation, also after a restart. */
export async function deliverTerminalWords(
  hostId: string,
  worktreeId: string,
  tabs: readonly ListedTab[]
): Promise<void> {
  if (!(await loadMobileNativeChatDrafts(hostId, worktreeId).catch(() => false))) {
    return
  }
  for (const tab of tabs) {
    const keys =
      tab.type === 'agent-session'
        ? [tab.conversationId, tab.sessionId]
        : tab.type === 'terminal'
          ? [tab.id, conversationOf(tab)]
          : []
    for (const key of keys) {
      const from = key && scopeOf(hostId, worktreeId, key)
      if (from && !held.has(from)) {
        moveMobileNativeChatTabDraft(from, mobileNativeChatScopeKey(hostId, worktreeId, tab.id)!)
      }
    }
  }
}
