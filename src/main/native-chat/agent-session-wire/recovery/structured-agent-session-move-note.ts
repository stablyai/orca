import { automaticSwitchMovedToSentence } from '#shared/agent-session/journal/automatic-switch-note'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '#shared/agent-session/journal/agent-session-turn-notice'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { AgentSessionJournal } from '../../agent-session-journal/store/journal-store'
import type { JournalWriterCommit } from '../../agent-session-journal/writing/journal-writer-changes'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import { structuredAgentSessionConversationFence } from '../host/structured-agent-session-provider-child'
import {
  cutPredatesProviderSwitch,
  isUsageLimitChatOpen
} from './structured-agent-session-usage-limit-disposition'
import { automaticAccountSwitchOnwardMovedText } from '../../../providers/accounts/automatic-switch-reason'
import {
  usageLimitMessageTag,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'

const switches = new WeakMap<AgentSessionJournal, { cut: string; from?: string }>()

export function rememberAccountSwitch(
  journal: AgentSessionJournal,
  cut: HostUsageLimitCut,
  from?: string
) {
  switches.set(journal, { cut: cut.turnItemId, from })
}

type Watch = { busy: boolean; again: boolean; accepted?: string; activity?: string }

function needsCheck(watch: Watch, commit: JournalWriterCommit, switched: boolean) {
  const publication = commit.publication
  const accepted = publication?.promptDispatches?.find(
    (d) => d.state === 'accepted' && (switched || usageLimitMessageTag(d.clientMessageId))
  )
  if (accepted) {
    watch.accepted = accepted.clientMessageId
    return true
  }
  return (
    watch.accepted &&
    publication?.items.some((item) => {
      if (readAgentJournalTurn(item.body)) {
        return true
      }
      if (item.turnScope?.kind !== 'turn' || item.turnScope.turnItemId === watch.activity) {
        return false
      }
      if (
        item.body.kind !== 'tool-call' &&
        !(
          item.body.kind === 'message' &&
          item.body.role === 'assistant' &&
          item.body.blocks.some((b) => b.type === 'text' && b.text.trim())
        )
      ) {
        return false
      }
      watch.activity = item.turnScope.turnItemId
      return true
    })
  )
}

export function createMoveNoteObserver(deps: () => StructuredAgentSessionHostDeps) {
  const pending = new WeakMap<AgentSessionJournal, Watch>()
  return (id: string, journal: AgentSessionJournal, commit?: JournalWriterCommit) => {
    const { usageLimitAutoContinue: auto, store, logger } = deps()
    const label = auto?.moveAccountLabel
    if (!label) {
      return
    }
    const watch: Watch = pending.get(journal) ?? { busy: false, again: false }
    if (!commit) {
      watch.accepted = undefined
    }
    if (commit && !needsCheck(watch, commit, switches.has(journal))) {
      return
    }
    pending.set(journal, watch)
    if (watch.busy) {
      watch.again = true
      return
    }
    watch.busy = true
    const epoch = journal.cursor().epoch
    const check = async () => {
      let recovering = !commit
      let retry = true
      do {
        watch.again = false
        try {
          const picked = switches.get(journal)
          const { move } = await journal.reads.input({
            kind: 'account-move',
            recovering,
            switchedCut: picked?.cut,
            messageId: watch.accepted
          })
          recovering = false
          const record = store.getRecord(id)
          if (
            !move ||
            !record ||
            epoch !== journal.cursor().epoch ||
            !isUsageLimitChatOpen(store, id) ||
            cutPredatesProviderSwitch(record, move)
          ) {
            continue
          }
          if (!watch.again) {
            watch.accepted = move.waitingFor
          }
          const fence = structuredAgentSessionConversationFence(store, id)
          for (const clientMessageId of move.stale) {
            await journal.appendTombstone({ provider: 'orca', clientMessageId }, { fence })
          }
          if (!move.accountId) {
            continue
          }
          const name = label(record.provider, move.accountId)
          const from = move.signedOutId
            ? label(record.provider, move.signedOutId)
            : picked && move.cutIds.includes(picked.cut)
              ? picked.from
              : undefined
          if (!name) {
            continue
          }
          const text = from
            ? automaticAccountSwitchOnwardMovedText(from, name)
            : automaticSwitchMovedToSentence(name)
          if (move.existing === text) {
            continue
          }
          await journal.appendItem(
            { provider: 'orca', clientMessageId: move.clientMessageId },
            {
              kind: 'status',
              text,
              tone: 'notice',
              presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION
            },
            {
              fence,
              atHandoverOf: move.messageId,
              turnScope: { kind: 'turn', turnItemId: move.turnItemId }
            }
          )
          if (picked === switches.get(journal)) {
            switches.delete(journal)
          }
        } catch (error) {
          logger.warn('Could not record account move', {
            scope: 'usage-limit-continue',
            sessionId: id,
            error
          })
          if (retry && epoch === journal.cursor().epoch) {
            retry = false
            watch.again = true
          }
        }
      } while (watch.again)
      watch.busy = false
    }
    void check()
  }
}
