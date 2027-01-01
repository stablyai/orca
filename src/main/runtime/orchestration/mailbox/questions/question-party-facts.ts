// The facts one decision reads about each party, read fresh before it: a chat's journal now (never
// its last event), a terminal agent's hook phase now, and the mailboxes a delivery pass would hand
// it mail from. A fact that can't be read counts as "not running, no wake", which tells early.
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { QuestionPartyFacts } from './question-reconcile'
import { mailTakerKey, sessionMailTaker } from '../../db/messages/mail-taker'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../../addressing/session-lineage/structured-session-lineage'
import { resolveStructuredWorkerIdentityForRoot } from '../../terminal-authority/structured-sessions/structured-worker-authority'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { ORCA_SESSION_ADDRESS_PREFIX } from '#shared/agent-session/identity/orca-session-address-prefix'

export type QuestionPartyReads = {
  /** The chat running this lineage root's conversation now. */
  liveSession(root: string): string
  /** Its lead turn runs now or left background work that may bring the answer, or waits on a person;
   *  false only once it is recorded as a success, null for any other end or when the chat isn't
   *  loaded here. */
  chatRunning(sessionId: string): Promise<boolean | 'awaits-person' | null>
  /** The chat a structured delivery pass would send this mailbox's mail to now, if it can take it. */
  chatReceiving(mailbox: string): string | null
  chatHandingOver(mailbox: string): boolean
  /** A bot's chat stopped at a usage limit: 'over' once only a person can continue it. */
  limitStop?(sessionId: string): Promise<'open' | 'over' | null>
  /** A live terminal agent: its pty, panes, whether typed input would answer a prompt, whether a
   *  person is being asked (its hook says so before the prompt is painted), whether delivery would
   *  type into it now (an agent that exited to its shell would not), its hook phase, and
   *  whether its last turn is recorded as a success. */
  terminal(handle: string): {
    ptyId: string
    paneKeys: readonly string[]
    asking: boolean
    awaitsPerson: boolean
    takesInput: boolean
    working: boolean
    succeeded: boolean
  } | null
  terminalHandingOver(ptyId: string): boolean
  /** False while the bot list isn't loaded. */
  botDeleted(botId: string): boolean
}

function openDispatchMailboxes(db: OrchestrationDb, column: string, ids: string[]): string[] {
  return db.db
    .prepare(
      `SELECT id FROM dispatch_contexts WHERE status IN ('pending', 'dispatched')
       AND ${column} IN (${ids.map(() => '?').join(',')})`
    )
    .all(...ids)
    .flatMap(({ id }) => (typeof id === 'string' ? [`dispatch:${id}`] : []))
}

/** Reads every fresh fact the parties need, then answers the decision synchronously. */
export async function readQuestionPartyFacts(
  db: OrchestrationDb,
  reads: QuestionPartyReads,
  parties: Iterable<string>
): Promise<QuestionPartyFacts> {
  const running = new Map<string, boolean>()
  const awaitingPerson = new Map<string, ReadonlySet<string>>()
  const mailboxes = new Map<string, readonly string[]>()
  const ptys = new Map<string, string>()
  const resting = new Set<string>()
  const limitStops = new Map<string, 'open' | 'over' | null | undefined>()
  for (const party of new Set(parties)) {
    if (party.startsWith('session:')) {
      const root = party.slice('session:'.length)
      const live = reads.liveSession(root)
      // Read before the turn: a chat that leaves its limit in between runs.
      limitStops.set(party, await reads.limitStop?.(live))
      const turn = await reads.chatRunning(live)
      running.set(party, turn === true)
      if (turn === false) {
        resting.add(party)
      }
      const ids = [...new Set([root, live])]
      // Mail can name a structured worker by its own handle, which reaches the same chat.
      const worker = resolveStructuredWorkerIdentityForRoot(root, db)
      const runs = ids.flatMap((id) =>
        isOrcaSessionId(id)
          ? db.runs
              .runsBoundToCoordinator({
                orcaSessionId: id,
                paneKey: worker?.paneKey ?? null,
                terminalHandle: worker?.handle ?? null
              })
              .map((run) => `run:${run.id}`)
          : []
      )
      const ownedMailboxes = [
        ...runs,
        ...openDispatchMailboxes(db, 'assignee_orca_session_id', ids)
      ]
      const all = new Set([
        ...(worker ? [worker.handle] : []),
        ...ids.map((id) => `${ORCA_SESSION_ADDRESS_PREFIX}${id}`),
        ...ownedMailboxes
      ])
      if (turn === 'awaits-person') {
        awaitingPerson.set(party, all)
      }
      mailboxes.set(
        party,
        limitStops.get(party) === 'over' && turn === null
          ? []
          : [...all].filter((mailbox) => reads.chatReceiving(mailbox) === live)
      )
    } else if (party.startsWith('terminal:')) {
      const handle = party.slice('terminal:'.length)
      const terminal = reads.terminal(handle)
      running.set(party, terminal?.working === true)
      const takesMail = terminal !== null && !terminal.asking && terminal.takesInput
      if (terminal && (terminal.awaitsPerson || takesMail)) {
        const ownedMailboxes = [
          ...terminal.paneKeys.flatMap((paneKey) =>
            db.runs.runsBoundToPane(paneKey).map((run) => `run:${run.id}`)
          ),
          ...openDispatchMailboxes(db, 'assignee_handle', [handle])
        ]
        if (terminal.awaitsPerson) {
          awaitingPerson.set(party, new Set(ownedMailboxes))
        }
        if (takesMail) {
          ptys.set(party, terminal.ptyId)
          if (terminal.succeeded) {
            resting.add(party)
          }
          mailboxes.set(party, [handle, ...ownedMailboxes])
        }
      }
    }
  }
  return {
    running: (party) => running.get(party) ?? false,
    stoppedAtLimit: (party) => limitStops.get(party) === 'open',
    awaitsPerson: (party, mailbox) => awaitingPerson.get(party)?.has(mailbox) === true,
    mailboxes: (party) => mailboxes.get(party) ?? [],
    stillReads: (party, mailbox) =>
      resting.has(party) && mailboxes.get(party)?.includes(mailbox) === true,
    handingOver: (party, mailbox) => {
      const ptyId = ptys.get(party)
      return ptyId ? reads.terminalHandingOver(ptyId) : reads.chatHandingOver(mailbox)
    },
    dispatchParty: (dispatchId) => dispatchParty(db, dispatchId),
    botDeleted: (botId) => reads.botDeleted(botId)
  }
}

/** The taker key a Dispatch's worker takes mail as: its chat's lineage root, or its terminal. */
export function dispatchParty(db: OrchestrationDb, dispatchId: string): string | null {
  const dispatch = db.dispatches.getDispatchContextById(dispatchId)
  if (dispatch?.assignee_orca_session_id) {
    return mailTakerKey(sessionMailTaker(dispatch.assignee_orca_session_id))
  }
  return dispatch?.assignee_handle ? `terminal:${dispatch.assignee_handle}` : null
}

/** The chat running a lineage root's conversation now; the root itself when that can't be read. */
export function liveLineageSession(root: string): string {
  const running = resolveLineageRunningSession(readAgentSessionRecordStore(), root)
  return running.kind === 'here' ? running.sessionId : root
}
