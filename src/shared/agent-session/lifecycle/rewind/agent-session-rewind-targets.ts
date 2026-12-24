import { AGENT_SESSION_FORKED_FROM_PRESENTATION } from '../records/agent-session-fork'
import { isAgentSessionRewindTarget, savedRewindKeys } from './agent-session-rewind'
import { readAgentJournalTurn } from '../records/agent-session-turn-record'
import type { StructuredAgentSessionState } from '../../view/live-read/structured-agent-session-reducer'
import type { AgentJournalRenderItem } from '../../journal/agent-session-journal-types'
import type { AgentJournalCursor } from '../../journal/agent-session-journal-identity'
import {
  agentSessionContextFloorSequence,
  isAgentSessionContextClear
} from '../../conversation-context/agent-session-context-clear'
import { isAgentSessionCompactionRow } from '../../conversation-context/agent-session-compaction'

/** User messages past `floor` the host can rewind to; a native rewind needs each message's provider id. */
export function agentSessionRewindTargetIds(
  {
    items,
    submissions
  }: Pick<StructuredAgentSessionState, 'submissions'> & {
    items: readonly AgentJournalRenderItem[]
  },
  floor: number,
  portable = false
): ReadonlySet<string> {
  const openers = turnOpeners(items)
  const openerFor = (turn: string): string | undefined => openers.get(turn)
  const keys = savedRewindKeys(submissions)
  // Codex names no user item for `/compact`: its command turn's provider turn is the boundary.
  const claimed = new Set(
    items.flatMap((item) => {
      const turn = readAgentJournalTurn(item.body)
      return turn?.providerTurnId && turn.userItemId ? [turn.userItemId] : []
    })
  )
  return new Set(
    items
      .filter(
        (item) =>
          item.sequence > floor &&
          isAgentSessionRewindTarget(item, openerFor) &&
          (portable
            ? !keys.omitted.has(item.itemId)
            : !keys.hasSubmission(item.itemId) ||
              keys.nativeIdentity(item.itemId) !== null ||
              (isCompactCommand(item) && claimed.has(item.itemId)))
      )
      .map((item) => item.itemId)
  )
}

function isCompactCommand(item: AgentJournalRenderItem): boolean {
  return item.body.kind === 'message' && item.body.command?.name === 'compact'
}

/** Finished compaction rows a command ran (`/compact`, or Orca's idle one), each with that command's
 *  message: rewinding the message returns the chat to just before the compaction. An automatic
 *  compaction sits inside a prompt's turn, which rewind only takes whole, so it gets none. */
export function agentSessionCompactionRewindTargets(
  items: readonly AgentJournalRenderItem[],
  eligible: ReadonlySet<string>
): ReadonlyMap<string, string> {
  const openers = turnOpeners(items)
  const commands = new Set(items.filter(isCompactCommand).map((item) => item.itemId))
  return new Map(
    items.flatMap((item) => {
      if (!isAgentSessionCompactionRow(item.body) || item.turnScope?.kind !== 'turn') {
        return []
      }
      const command = openers.get(item.turnScope.turnItemId)
      return command && commands.has(command) && eligible.has(command)
        ? [[item.itemId, command] as const]
        : []
    })
  )
}

function turnOpeners(items: readonly AgentJournalRenderItem[]): Map<string, string> {
  const openers = new Map<string, string>()
  for (const item of items) {
    const opener = readAgentJournalTurn(item.body)?.userItemId
    if (opener) {
      openers.set(item.itemId, opener)
    }
  }
  return openers
}

/** Rewind stays after inherited history, the latest /clear and the host's context floor. */
export function agentSessionRewindContextFloor(
  state: Pick<StructuredAgentSessionState, 'epoch'> & { items: readonly AgentJournalRenderItem[] },
  contextFloor: AgentJournalCursor | undefined
): number {
  let floor = agentSessionContextFloorSequence(contextFloor, state.epoch)
  for (const item of state.items) {
    if (
      isAgentSessionContextClear(item.body) ||
      (item.body.kind === 'status' &&
        item.body.presentation === AGENT_SESSION_FORKED_FROM_PRESENTATION)
    ) {
      floor = Math.max(floor, item.sequence)
    }
  }
  return floor
}
