import { canonicalJson } from '#shared/json/canonical-json'
import { durableDraftRowKey } from '../../../../drafts/durable-draft-rows'
import {
  rememberSavedConversations,
  type DraftConversations
} from './mobile-native-chat-draft-conversations'
import type { PersistedDraftTracker } from './mobile-native-chat-persisted-draft-tracker'
import {
  parseSavedDrafts,
  type MobileNativeChatSavedDraft
} from './mobile-native-chat-saved-drafts'

export type MobileNativeChatDraftSource = {
  // Every scope's saveable draft, or those of `only`; only tab scopes are kept.
  saved: (only?: readonly string[]) => Map<string, MobileNativeChatSavedDraft>
  // Puts back a saved draft unless the tab already holds user input.
  restore: (scope: string, draft: MobileNativeChatSavedDraft) => void
  // Another page saved `saved` over `before`: takes the parts this page still holds as they were.
  adopt: (
    scope: string,
    saved: MobileNativeChatSavedDraft | undefined,
    before: MobileNativeChatSavedDraft | undefined
  ) => void
  // Takes everything unsent from one tab scope to another.
  move: (from: string, to: string) => void
  // What is queued in a tab that was closed waits for a tap.
  pause: (scope: string) => void
  // Every scope `move` could take something from.
  held: () => string[]
}

/** The row a chat's unsent draft is kept in, with the rest of its workspace's. */
export function mobileNativeChatDraftRowKey(scope: string): string {
  const [hostId = '', worktreeId = ''] = scope.split('\0')
  return durableDraftRowKey(hostId, 'chat', worktreeId, '')
}

type AdoptingWorkspace = DraftConversations & {
  hostId: string
  worktreeId: string
  heldBefore: ReadonlyMap<string, MobileNativeChatSavedDraft>
  tracker: Pick<PersistedDraftTracker, 'rekey'>
}

/** Takes, tab by tab, what another page saved over what the store held for this one. */
export function adoptSavedTabs<T extends AdoptingWorkspace>(
  source: MobileNativeChatDraftSource | null,
  workspace: T,
  value: unknown
): T {
  const { closedHere, heldBefore, hostId, worktreeId } = workspace
  const saved = workspace.tracker.rekey(parseSavedDrafts(value))
  rememberSavedConversations(workspace, saved)
  for (const tabId of new Set([...saved.keys(), ...heldBefore.keys()])) {
    const changed = canonicalJson(saved.get(tabId)) !== canonicalJson(heldBefore.get(tabId))
    if (changed && !closedHere.has(tabId)) {
      const scope = `${hostId}\0${worktreeId}\0${tabId}`
      source?.adopt(scope, saved.get(tabId), heldBefore.get(tabId))
    }
  }
  return workspace
}
