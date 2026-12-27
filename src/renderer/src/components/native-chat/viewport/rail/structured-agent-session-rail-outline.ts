// Use outline entries only before the authoritative loaded suffix; gaps in sequence coverage make the outline stale and require loaded-only rail entries.

import type { AgentSessionConversationOutline } from '../../../../../../shared/agent-session/view/messages/agent-session-conversation-outline'
import type { NativeChatRailOutlineEntry } from './native-chat-message-rail-items'

export type StructuredRailOutlineWindow = {
  epoch: string | null
  /** Sequence of the oldest loaded journal item; null when nothing is loaded. */
  oldestLoadedSequence: number | null
  hasOlder: boolean
  /** The latest `/clear` divider's sequence, 0 for none: nothing before it is listed. */
  contextFloor: number
}

export type StructuredRailOutlineView =
  /** Everything is loaded, or nothing is: the loaded rail is already the whole thread. */
  | { kind: 'complete' }
  /** An older host's outline may list agent-written inputs, so the rail keeps to loaded messages. */
  | { kind: 'unattributed' }
  | { kind: 'fresh'; entries: readonly NativeChatRailOutlineEntry[] }
  | { kind: 'stale' }

const COMPLETE: StructuredRailOutlineView = { kind: 'complete' }
const STALE: StructuredRailOutlineView = { kind: 'stale' }
const UNATTRIBUTED: StructuredRailOutlineView = { kind: 'unattributed' }

const views = new WeakMap<
  AgentSessionConversationOutline,
  { edge: number; floor: number; count: number; view: StructuredRailOutlineView }
>()

export function selectStructuredRailOutline(
  outline: AgentSessionConversationOutline | null,
  window: StructuredRailOutlineWindow
): StructuredRailOutlineView {
  const { epoch, oldestLoadedSequence, hasOlder, contextFloor } = window
  if (!hasOlder || epoch === null || oldestLoadedSequence === null) {
    return COMPLETE
  }
  if (!outline || outline.cursor.epoch !== epoch) {
    return STALE
  }
  // Before coverage: refetching an older host's outline as the window moves would only return another unusable one.
  if (outline.humanMessagesOnly !== true) {
    return UNATTRIBUTED
  }
  if (outline.cursor.sequence < oldestLoadedSequence - 1) {
    return STALE
  }
  // Reuse view identity until covered entries change; streaming often moves the edge without crossing a prompt.
  const prior = views.get(outline)
  const cached = prior?.floor === contextFloor ? prior : undefined
  if (cached?.edge === oldestLoadedSequence) {
    return cached.view
  }
  const listed = (entry: { sequence: number }) =>
    entry.sequence > contextFloor && entry.sequence < oldestLoadedSequence
  let count = 0
  for (const entry of outline.entries) {
    if (listed(entry)) {
      count += 1
    }
  }
  // "Older than the edge" only grows or shrinks with it, so an equal count is the same set.
  const view: StructuredRailOutlineView =
    cached?.count === count
      ? cached.view
      : {
          kind: 'fresh',
          entries: outline.entries.filter(listed).map((entry) => ({
            id: entry.itemId,
            slotIndex: null,
            text: entry.preview,
            hasImages: entry.imageCount > 0,
            timestamp: entry.timestamp ?? null,
            reply: entry.reply,
            turnKey: entry.turnKey
          }))
        }
  views.set(outline, { edge: oldestLoadedSequence, floor: contextFloor, count, view })
  return view
}
