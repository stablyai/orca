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

function moveUnsent(from: string, to: string): void {
  if (hasUnsent(from)) {
    moveMobileNativeChatTabDraft(from, to)
    noteKeptUnsentScope(to)
  }
  forgetKeptUnsentScope(from)
}
const held = new Set<string>()
export type HeldTerminalWords = {
  keep: (words: string) => Promise<boolean>
  stay: (line: string | null) => void
  leave: (sessionId?: string) => void
  wait: () => void
}
/** Saves words typed in a terminal before clear or close; `key` is the tab or conversation id. */
export function holdTerminalWords(host: string, worktree: string, tabId: string, key = tabId) {
  const scope = scopeOf(host, worktree, keptUnsentTabId(key))
  const tabScope = scopeOf(host, worktree, tabId)
  let before = ''
  let kept = ''
  held.add(scope)
  return {
    keep: async (words: string) => {
      if (words && words !== kept) {
        if (!(await loadMobileNativeChatDrafts(host, worktree).catch(() => false))) {
          return false
        }
        before = kept && words.includes(kept) ? before : readMobileNativeChatDraftText(scope)
        setMobileNativeChatDraftText(scope, appendReturnedDraftText(before, words))
        noteKeptUnsentScope(scope)
        kept = words
      }
      const text = readMobileNativeChatDraftText(scope)
      return !kept || flushMobileNativeChatDraftSave(scope, text).catch(() => false)
    },
    stay: (line: string | null) => {
      held.delete(scope)
      if (kept && line?.includes(kept)) {
        setMobileNativeChatDraftText(scope, before)
      }
      moveUnsent(scope, tabScope)
    },
    leave: (sessionId?: string) => {
      held.delete(scope)
      moveUnsent(tabScope, scope)
      if (sessionId) {
        moveUnsent(scope, scopeOf(host, worktree, keptUnsentTabId(sessionId)))
      }
    },
    wait: () => void held.delete(scope)
  }
}

type Tab = Pick<MobileSessionTab, 'type' | 'id'> &
  Partial<
    Pick<Extract<MobileSessionTab, { type: 'agent-session' }>, 'conversationId' | 'sessionId'> &
      Pick<Extract<MobileSessionTab, { type: 'terminal' }>, 'agentStatus' | 'nativeChatIdentity'>
  >
/** Gives kept words to the tab that shows their terminal or chat, also after a restart. */
export async function deliverTerminalWords(host: string, worktree: string, tabs: readonly Tab[]) {
  if (!tabs.length || !(await loadMobileNativeChatDrafts(host, worktree).catch(() => false))) {
    return
  }
  const ready = keptUnsentKeys(host, worktree).filter(([scope]) => !held.has(scope))
  if (!ready.length) {
    return
  }
  const byKey = new Map<string, string>()
  for (const { id, type, sessionId, conversationId } of tabs) {
    for (const key of [type === 'terminal' ? id : sessionId, conversationId]) {
      if (key && !byKey.has(key)) {
        byKey.set(key, id)
      }
    }
  }
  for (const [scope, key] of ready) {
    const tabId = byKey.get(key)
    if (tabId) {
      moveUnsent(scope, scopeOf(host, worktree, tabId))
    }
  }
}
type GoneTerminal = { conversationId: string; until: number; otherTabs: ReadonlySet<string> }
const gone = new Map<string, Map<string, GoneTerminal>>()
function pruneExpiredGone(now: number): void {
  for (const [owner, bucket] of gone) {
    for (const [id, entry] of bucket) {
      if (now <= entry.until) {
        return
      }
      bucket.delete(id)
    }
    gone.delete(owner)
  }
}
/** Hands a gone terminal's draft to a newly opened matching chat; returns still-waiting tab IDs. */
export function followMovedTerminalDrafts(
  host: string,
  worktree: string,
  before: readonly Tab[],
  after: readonly Tab[]
): string[] {
  const prefix = `${host}\0${worktree}\0`
  const listed = new Set(after.map((tab) => tab.id))
  const now = Date.now()
  const until = now + MOVED_TERMINAL_WAIT_MS
  let otherTabs: Set<string> | undefined
  let bucket: Map<string, GoneTerminal> | undefined
  for (const tab of before.filter(({ id, type }) => type === 'terminal' && !listed.has(id))) {
    const conversationId = tab.agentStatus?.providerSession?.id ?? tab.nativeChatIdentity?.sessionId
    if (conversationId && hasUnsent(`${prefix}${tab.id}`)) {
      if (!otherTabs || !bucket) {
        pruneExpiredGone(now)
        // Leave unnamed provisional chats eligible: desktop opens the replacement tab before closing the terminal.
        otherTabs = new Set(
          before.map((t) => (t.type === 'agent-session' && !t.conversationId ? '' : t.id))
        )
        otherTabs.delete('')
        bucket = gone.get(prefix) ?? new Map()
        gone.delete(prefix)
        gone.set(prefix, bucket)
      }
      bucket.delete(tab.id)
      bucket.set(tab.id, { conversationId, until, otherTabs })
    }
  }
  const ours = gone.get(prefix)
  if (!ours?.size) {
    return []
  }
  const chats = new Map<string, string[]>()
  for (const { type, id, conversationId } of after) {
    if (type === 'agent-session' && conversationId && !chats.get(conversationId)?.push(id)) {
      chats.set(conversationId, [id])
    }
  }
  const waiting: string[] = []
  for (const [tabId, entry] of ours) {
    if (now > entry.until || listed.has(tabId)) {
      ours.delete(tabId)
    } else {
      const chatId = chats.get(entry.conversationId)?.find((id) => !entry.otherTabs.has(id))
      if (chatId) {
        moveMobileNativeChatTabDraft(`${prefix}${tabId}`, scopeOf(host, worktree, chatId))
        ours.delete(tabId)
      } else {
        waiting.push(tabId)
      }
    }
  }
  if (!ours.size) {
    gone.delete(prefix)
  }
  return waiting
}
