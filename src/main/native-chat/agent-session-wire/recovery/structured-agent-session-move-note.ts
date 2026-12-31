import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '#shared/agent-session/journal/agent-session-turn-notice'
import { isRootAgentJournalItem } from '#shared/agent-session/journal/agent-session-journal-producer'
import { automaticSwitchMovedToSentence } from '#shared/agent-session/journal/automatic-switch-note'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { automaticAccountSwitchOnwardMovedText } from '../../../providers/accounts/automatic-switch-reason'
import type { AgentSessionJournal } from '../../agent-session-journal/store/journal-store'
import type { JournalWriterCommit } from '../../agent-session-journal/writing/journal-writer-changes'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import { structuredAgentSessionConversationFence } from '../host/structured-agent-session-provider-child'
import { cutPredatesProviderSwitch } from './structured-agent-session-usage-limit-disposition'

/** Words only: an account can refuse before it opens the turn that would name it. */
const signedOut = new WeakMap<AgentSessionJournal, { turnItemId: string; label: string }>()

export function noteSignedOutAccount(
  journal: AgentSessionJournal,
  turnItemId: string,
  label: string | undefined
) {
  if (label) {
    signedOut.set(journal, { turnItemId, label })
  } else {
    signedOut.delete(journal)
  }
}

/** The turn this row shows at work: reply text, a tool or a successful finish. */
function workingTurn(item: AgentJournalRenderItem): string | undefined {
  const { itemId, body, turnScope } = item
  if (!isRootAgentJournalItem(item)) {
    return undefined
  }
  if (readAgentJournalTurnOutcome(readAgentJournalTurn(body)) === 'success') {
    return itemId
  }
  const works =
    body.kind === 'tool-call' ||
    (body.kind === 'message' &&
      body.role === 'assistant' &&
      body.blocks.some((block) => block.type === 'text' && block.text.trim()))
  return works && turnScope?.kind === 'turn' ? turnScope.turnItemId : undefined
}

async function recordMove(
  { usageLimitAutoContinue: auto, store }: StructuredAgentSessionHostDeps,
  id: string,
  journal: AgentSessionJournal,
  turnItemId?: string
) {
  const { epoch } = journal.cursor()
  const { move } = await journal.reads.input({ kind: 'account-move', turnItemId })
  const record = store.getRecord(id)
  if (
    !move ||
    !record ||
    epoch !== journal.cursor().epoch ||
    cutPredatesProviderSwitch(record, { fence: move.fromFence })
  ) {
    return
  }
  const label = (account: string) => auto?.moveAccountLabel?.(record.provider, account)
  const to = label(move.accountId)
  if (!to) {
    return
  }
  const refused = signedOut.get(journal)
  const from = move.signedOutId
    ? label(move.signedOutId)
    : refused && move.stoppedTurnIds.includes(refused.turnItemId)
      ? refused.label
      : undefined
  const text = from
    ? automaticAccountSwitchOnwardMovedText(from, to)
    : automaticSwitchMovedToSentence(to)
  if (move.written.includes(text)) {
    return
  }
  await journal.appendItem(
    { provider: 'orca', clientMessageId: move.noteId },
    {
      kind: 'status',
      text,
      tone: 'notice',
      presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION
    },
    {
      fence: structuredAgentSessionConversationFence(store, id),
      ...(move.messageId ? { atHandoverOf: move.messageId } : {}),
      turnScope: { kind: 'turn', turnItemId: move.turnItemId }
    }
  )
}

/** Checks each turn once, at its first work, and the newest working turn when a chat opens. */
export function createMoveNoteObserver(deps: () => StructuredAgentSessionHostDeps) {
  const checked = new WeakMap<AgentSessionJournal, Set<string>>()
  return (id: string, journal: AgentSessionJournal, commit?: JournalWriterCommit) => {
    if (!deps().usageLimitAutoContinue?.moveAccountLabel) {
      return
    }
    const seen = checked.get(journal) ?? new Set()
    checked.set(journal, seen)
    const check = async (turnItemId?: string) => {
      const record = () => recordMove(deps(), id, journal, turnItemId)
      try {
        // A turn's last row has no later one to bring the check back.
        await record().catch(record)
      } catch (error) {
        if (turnItemId) {
          seen.delete(turnItemId)
        }
        deps().logger.warn('Could not record account move', {
          scope: 'usage-limit-continue',
          sessionId: id,
          error
        })
      }
    }
    if (!commit) {
      void check()
      return
    }
    for (const item of commit.publication?.items ?? []) {
      const turnItemId = workingTurn(item)
      if (turnItemId && !seen.has(turnItemId)) {
        seen.add(turnItemId)
        void check(turnItemId)
      }
    }
  }
}
