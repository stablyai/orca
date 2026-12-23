import { readCodexThreadItem, type CodexThreadItem } from '../items/codex-thread-item-identity'
import { readCodexSubagentAnnouncements } from '../background-work/codex-subagent-activity'
import {
  CODEX_COLLAB_AGENT_TOOL_CALL_ITEM_TYPE,
  readReceiverThreadIds
} from '../items/codex-collab-agent-tool-call'
import type { KeptCodexSpawn } from './codex-kept-turn-ordinals'

/** A child as the tracker learns of it from a spawn, so Stop reaches it and its end settles it. */
export function spawnOf(
  parentThreadId: string,
  childThreadId: string,
  label: string | null = null
): KeptCodexSpawn {
  return {
    threadId: parentThreadId,
    turnId: '',
    item: {
      type: CODEX_COLLAB_AGENT_TOOL_CALL_ITEM_TYPE,
      id: `kept-subagent:${childThreadId}`,
      tool: 'spawnAgent',
      status: 'completed',
      // A spawn's prompt is what names its child's row.
      ...(label ? { prompt: label } : {}),
      receiverThreadIds: [childThreadId]
    }
  }
}

/** Parents before their children, so each registers under one already known. */
export function parentsFirst(spawns: KeptCodexSpawn[], primaryThreadId: string): KeptCodexSpawn[] {
  const known = new Set([primaryThreadId])
  const ordered: KeptCodexSpawn[] = []
  let rest = spawns
  while (rest.length > 0) {
    const ready = rest.filter((spawn) => known.has(spawn.threadId))
    const next = ready.length > 0 ? ready : rest
    for (const spawn of next) {
      ordered.push(spawn)
      readReceiverThreadIds(spawn.item).forEach((id) => known.add(id))
    }
    rest = rest.filter((spawn) => !next.includes(spawn))
  }
  return ordered
}

/** The helpers a turn spawned, without restoring it. */
export function announceSpawns(
  turn: Record<string, unknown>,
  threadId: string,
  onSpawn?: (childThreadId: string, turnId: string, item: CodexThreadItem) => void
): void {
  for (const raw of onSpawn && Array.isArray(turn.items) ? turn.items : []) {
    const item = readCodexThreadItem(raw)
    for (const announcement of item ? readCodexSubagentAnnouncements(item, threadId) : []) {
      if (announcement.spawned) {
        onSpawn!(announcement.agentThreadId, String(turn.id), item!)
      }
    }
  }
}

export function pendingHelpers(
  threadId: string,
  primary: string,
  parentOf: ReadonlyMap<string, string>,
  spawns: ReadonlyMap<string, KeptCodexSpawn>
) {
  const lineage = [threadId]
  let at = parentOf.get(threadId)
  while (at && at !== primary && !lineage.includes(at)) {
    lineage.push(at)
    at = parentOf.get(at)
  }
  const children = [...spawns].flatMap(([id, s]) => (s.threadId === threadId ? [id] : []))
  if ([...lineage, ...children].some((id) => id.length > 1_024)) {
    throw new Error('too-large')
  }
  return { lineage, children }
}
