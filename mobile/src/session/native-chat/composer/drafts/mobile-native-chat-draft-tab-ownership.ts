import type { MobileSessionTab } from '../../../tabs/mobile-session-tabs'

export type DraftTabOwnership = { scope: string; hostListed: Set<string>; phoneOwned: Set<string> }

// Why: created/optimistic tabs precede their host listing; only a host-listed tab's absence proves retirement.
export function trackPhoneOwnedDraftTabs(
  ref: { current: DraftTabOwnership | null },
  scope: string,
  listedTabs: readonly MobileSessionTab[],
  phoneTabs: readonly MobileSessionTab[]
): ReadonlySet<string> {
  let ownership = ref.current
  if (ownership?.scope !== scope) {
    // Tabs restored before any host listing are unproven, so they are not claimed as phone-owned.
    ownership = { scope, hostListed: new Set(), phoneOwned: new Set() }
    ref.current = ownership
  } else {
    for (const tab of phoneTabs) {
      if (!ownership.hostListed.has(tab.id)) {
        ownership.phoneOwned.add(tab.id)
      }
    }
  }
  for (const tab of listedTabs) {
    ownership.hostListed.add(tab.id)
    ownership.phoneOwned.delete(tab.id)
  }
  return ownership.phoneOwned
}

/** A chat in the host's tab list; reopened, it can come back under another tab id. */
export type MobileNativeChatListedChat = { id: string; sessionId: string }

const resumedBy = (tab: MobileSessionTab): string | undefined =>
  tab.type === 'terminal' ? tab.agentStatus?.providerSession?.id : undefined

/** Terminals open on the same session as another. Each keeps its own text: closing one gives the other none. */
export function sharedTerminals(tabs: readonly MobileSessionTab[]): Set<string> {
  const first = new Map<string, string>()
  const shared = new Set<string>()
  for (const tab of tabs) {
    const session = resumedBy(tab)
    const other = session && first.get(session)
    if (other && other !== tab.id) {
      shared.add(other).add(tab.id)
    } else if (session) {
      first.set(session, tab.id)
    }
  }
  return shared
}

/** Each tab's conversation: a chat's own, or the one its terminal agent resumes. */
export function listedChatsOf(tabs: readonly MobileSessionTab[]): MobileNativeChatListedChat[] {
  const shared = sharedTerminals(tabs)
  return tabs.flatMap((tab) => {
    const sessionId = tab.type === 'agent-session' ? tab.sessionId : resumedBy(tab)
    return sessionId && !shared.has(tab.id) ? [{ id: tab.id, sessionId }] : []
  })
}

const STARTS_WITHIN_MS = 60_000
const firstSeenAt = new Map<string, number>()

/** A terminal agent just started names its session a moment later: until then a closed tab's text may be its. */
export function agentStillStarting(tabs: readonly MobileSessionTab[]): boolean {
  const now = Date.now()
  // Every one of them, so each one's minute starts as it is first seen.
  const waiting = tabs.filter((tab) => {
    if (tab.type !== 'terminal' || !tab.launchAgent || resumedBy(tab)) {
      return false
    }
    const seenAt = firstSeenAt.get(tab.id) ?? now
    firstSeenAt.set(tab.id, seenAt)
    return now - seenAt < STARTS_WITHIN_MS
  })
  return waiting.length > 0
}
