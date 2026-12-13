import { agentJournalSubmissionKey } from '../../journal/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../../journal/agent-session-journal-producer'
import { AGENT_SESSION_FORKED_FROM_PRESENTATION } from '../records/agent-session-fork'
import {
  isAgentSessionRewindTarget,
  isVibeRewindItem,
  isVibeRewindTurn,
  savedRewindKeys,
  type VibeRewindScope
} from './agent-session-rewind'
import { readAgentJournalTurn } from '../records/agent-session-turn-record'
import type { StructuredAgentSessionState } from '../../view/live-read/structured-agent-session-reducer'
import type { AgentJournalRenderItem } from '../../journal/agent-session-journal-types'
import type { AgentJournalCursor } from '../../journal/agent-session-journal-identity'
import {
  agentSessionContextFloorSequence,
  isAgentSessionContextClear
} from '../../conversation-context/agent-session-context-clear'

/** User messages past `floor` the host can rewind to; a native rewind needs each message's provider id. */
export function agentSessionRewindTargetIds(
  {
    items,
    submissions
  }: Pick<StructuredAgentSessionState, 'submissions'> & {
    items: readonly AgentJournalRenderItem[]
  },
  floor: number,
  portable = false,
  vibe?: VibeRewindScope
): ReadonlySet<string> {
  const keys = savedRewindKeys(submissions)
  const aliases = new Map<string, string | undefined>()
  if (vibe) {
    for (const submission of submissions) {
      const alias = submission.providerItemId
      if (submission.dispatchState === 'accepted' && alias) {
        aliases.set(
          alias,
          aliases.has(alias) ? undefined : agentJournalSubmissionKey(submission.clientMessageId)
        )
      }
    }
  }
  const openers = new Map<string, string | undefined>()
  for (const item of items) {
    const turn = readAgentJournalTurn(item.body)
    if (!turn?.userItemId) {
      continue
    }
    if (!vibe) {
      openers.set(item.itemId, turn.userItemId)
    } else if (item.sequence > floor && isRootAgentJournalItem(item)) {
      const key = aliases.has(turn.userItemId) ? aliases.get(turn.userItemId) : turn.userItemId
      if (!key) {
        continue
      }
      const valid =
        isVibeRewindItem(vibe, turn.userItemId, true) &&
        isVibeRewindTurn(vibe, item.itemId, turn.providerTurnId ?? turn.turnId)
      openers.set(key, valid && !openers.has(key) ? item.itemId : undefined)
    }
  }
  return new Set(
    items
      .filter((item) => {
        if (item.sequence <= floor) {
          return false
        }
        if (vibe) {
          const key = keys.providerKey(item.itemId)
          const owner = openers.get(item.itemId)
          return (
            Boolean(owner) &&
            isRootAgentJournalItem(item) &&
            !keys.unaccepted.has(item.itemId) &&
            isVibeRewindItem(vibe, item.itemId, true) &&
            isVibeRewindItem(vibe, key, true) &&
            isAgentSessionRewindTarget(item, (turn) => (turn === owner ? item.itemId : undefined))
          )
        }
        return (
          (portable
            ? !keys.omitted.has(item.itemId)
            : keys.nativeIdentity(item.itemId) !== null || !keys.hasSubmission(item.itemId)) &&
          isAgentSessionRewindTarget(item, (turn) => openers.get(turn))
        )
      })
      .map((item) => item.itemId)
  )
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
