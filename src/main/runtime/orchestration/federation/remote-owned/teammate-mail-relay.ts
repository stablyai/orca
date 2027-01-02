import { errorMessage } from '#shared/errors/error-message'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { OrchestrationError } from '../../orchestration-error'
import { readMessageSenderDispatch } from '../../db/messages/message-sender-dispatch'
import { getRemoteDispatch } from '../../db/remote-owned/remote-dispatch-records'
import { getRemoteRunLink, type RemoteRunLinkRow } from '../../db/remote-owned/remote-run-links'
import { callRemoteOwnedServer, remoteForwardRequestId } from './remote-owned-calls'
import {
  DISPATCH_PREFIX,
  TEAMMATE_MAIL_KEY,
  TeammateMail,
  deliverTeammateMailHere
} from './teammate-mail-send'

// Long enough for a send that starts the teammate's follow-up there and waits for it to be ready.
const DELIVER_TIMEOUT_MS = 180_000

/** Where a Run's worker runs, as its coordinator knows it, or why mail from that Run may not reach it. */
type TeammateRoute =
  | { kind: 'server'; link: RemoteRunLinkRow }
  | { kind: 'here' }
  | { kind: 'refused'; code: 'dispatch_not_found' | 'remote_link_closed'; why: string }

/**
 * On the Run's coordinator: a worker of `runId` on whatever host. A worker of another Run, or one
 * whose host's link closed, is never reached, so no Run's worker mails or takes another Run's.
 */
function locateRunTeammate(db: OrchestrationDb, runId: string, dispatchId: string): TeammateRoute {
  const remote = getRemoteDispatch(db, dispatchId)
  if (remote) {
    if (remote.run_id !== runId) {
      return {
        kind: 'refused',
        code: 'dispatch_not_found',
        why: `${dispatchId} works in another Run`
      }
    }
    const link = getRemoteRunLink(db, remote.conversation_id)
    return link?.state === 'open'
      ? { kind: 'server', link }
      : {
          kind: 'refused',
          code: 'remote_link_closed',
          why: `${dispatchId}'s host no longer runs this Run (a reset or a re-pair)`
        }
  }
  const local = db.federatedDispatches.getFederatedDispatch(dispatchId)
    ? undefined
    : db.dispatches.getDispatchContextById(dispatchId)
  if (!local) {
    return {
      kind: 'refused',
      code: 'dispatch_not_found',
      why: `this Run has no worker ${dispatchId}`
    }
  }
  return local.run_id === runId
    ? { kind: 'here' }
    : { kind: 'refused', code: 'dispatch_not_found', why: `${dispatchId} works in another Run` }
}

type Carrier = {
  id: string
  mail: TeammateMail
  sender: string
  /** The link of the sender's host. */
  link: RemoteRunLinkRow
}

/** Whether a pulled worker mail is teammate mail, which the coordinator delivers instead of reading. */
export function carriesTeammateMail(payload: string | null): boolean {
  return carriedTeammateMail(payload) !== undefined
}

/** On import: a carrier stays unread until it is delivered or its failure told, but only one from
 *  a worker this link placed there, which its server vouches for, is ever delivered. */
export function holdTeammateMail(
  db: OrchestrationDb,
  link: RemoteRunLinkRow,
  carrier: { id: string; dispatchId?: string | null }
): void {
  const sender = carrier.dispatchId ? getRemoteDispatch(db, carrier.dispatchId) : undefined
  if (sender?.conversation_id !== link.conversation_id) {
    db.inbox.markAsRead([carrier.id], { kind: 'orca' })
  }
}

/** The mailbox a Run's carriers wait in, which no party reads: unread until relayed. */
export function teammateRelayMailbox(runId: string): string {
  return `relay:run:${runId}`
}

const relaying = new Set<string>()
// One carrier at a time per sending host's link, so a worker's mail arrives in the order it sent it.
const queues = new Map<string, Promise<void>>()

/**
 * On the coordinator, at every pull from a host: deliver the teammate mail its workers sent where
 * each teammate runs, naming the sender so a reply goes back the same way. A carrier stays unread
 * until then, so a quit or crash before delivery only delays it. A mail it cannot deliver tells
 * its sender, and the coordinator when the sender cannot be told or the cause is not a wrong ID.
 */
export function relayTeammateMail(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  environmentId: string
): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT names this column.
  const rows = db.db
    .prepare(
      `SELECT DISTINCT m.id, m.sequence FROM remote_run_links l
       JOIN messages m ON m.to_handle = 'relay:run:' || l.run_id AND m.read = 0
       WHERE l.environment_id = ? ORDER BY m.sequence`
    )
    .all(environmentId) as { id: string }[]
  for (const { id } of rows.filter((row) => !relaying.has(row.id))) {
    const carrier = readCarrier(db, id)
    if (!carrier) {
      dropCarrier(runtime, db, id)
      continue
    }
    relaying.add(id)
    const key = carrier.link.conversation_id
    const next = (queues.get(key) ?? Promise.resolve())
      .then(() => relayCarrier(runtime, db, carrier))
      .finally(() => {
        relaying.delete(id)
        if (queues.get(key) === next) {
          queues.delete(key)
        }
      })
    queues.set(key, next)
  }
}

function readCarrier(db: OrchestrationDb, id: string): Carrier | undefined {
  const message = db.inbox.getMessageById(id)
  const mail = TeammateMail.safeParse(carriedTeammateMail(message?.payload ?? null))
  const sender = readMessageSenderDispatch(db, id)?.dispatchId
  const remote = sender ? getRemoteDispatch(db, sender) : undefined
  const link = remote ? getRemoteRunLink(db, remote.conversation_id) : undefined
  return mail.success && sender && link?.state === 'open' && message?.run_id === link.run_id
    ? { id, mail: mail.data, sender, link }
    : undefined
}

/** A carrier that can no longer go anywhere (its sender's host link closed): done, and the coordinator told. */
function dropCarrier(runtime: OrcaRuntimeService, db: OrchestrationDb, id: string): void {
  const message = db.inbox.getMessageById(id)
  db.inbox.markAsRead([id], { kind: 'orca' })
  if (!message) {
    return
  }
  db.messages.insertMessage({
    from: message.from_handle,
    to: `run:${message.run_id}`,
    type: 'escalation',
    subject: `${message.subject} was not delivered`,
    body: `Orca could not deliver this mail: its sender's host no longer runs this Run (a reset or a re-pair), so its sender was not told either.`,
    runId: message.run_id
  })
  runtime.parts.mail.notifyMessageArrived(`run:${message.run_id}`, 'escalation')
}

async function relayCarrier(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  carrier: Carrier
): Promise<void> {
  const { mail, sender, link } = carrier
  try {
    await deliverTeammateMail(runtime, db, carrier)
  } catch (error) {
    const why = errorMessage(error)
    const code = error instanceof OrchestrationError ? error.code : 'delivery_failed'
    const told = await callRemoteOwnedServer(runtime, link, {
      method: 'orchestration.send',
      params: {
        to: `${DISPATCH_PREFIX}${sender}`,
        type: 'status',
        subject: `Not delivered (${code}): ${mail.subject}`,
        body: `Orca could not deliver your mail "${mail.subject}" to ${mail.to}: ${why}`
      },
      timeoutMs: DELIVER_TIMEOUT_MS,
      requestId: remoteForwardRequestId('teammate-mail-undelivered', carrier.id),
      whileLink: ['open']
    }).then(
      () => true,
      () => false
    )
    if (!told || code !== 'dispatch_not_found') {
      db.messages.insertMessage({
        from: `${DISPATCH_PREFIX}${sender}`,
        to: `run:${link.run_id}`,
        type: 'escalation',
        subject: `Mail from ${sender} to ${mail.to} was not delivered`,
        body: `Orca could not deliver ${sender}'s mail "${mail.subject}" to ${mail.to}: ${why}${told ? '' : ' Its sender was not told either.'}`,
        runId: link.run_id
      })
      runtime.parts.mail.notifyMessageArrived(`run:${link.run_id}`, 'escalation')
    }
  }
  db.inbox.markAsRead([carrier.id], { kind: 'orca' })
}

async function deliverTeammateMail(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  { id, mail, sender, link }: Carrier
): Promise<void> {
  const target = mail.to.slice(DISPATCH_PREFIX.length)
  const route = locateRunTeammate(db, link.run_id, target)
  if (route.kind === 'refused') {
    throw new OrchestrationError(route.code, route.why)
  }
  const teammateFrom = `${DISPATCH_PREFIX}${sender}`
  if (route.kind === 'server') {
    await callRemoteOwnedServer(runtime, route.link, {
      method: 'orchestration.send',
      params: { ...mail, type: 'status', teammateFrom },
      timeoutMs: DELIVER_TIMEOUT_MS,
      // One delivery per carried mail, whatever retries it.
      requestId: remoteForwardRequestId('teammate-mail', id),
      whileLink: ['open']
    })
    return
  }
  // Named by its carrier, so a carrier relayed again after a crash delivers nothing twice.
  const delivered = `${id}_relayed`
  if (!db.inbox.getMessageById(delivered)) {
    await deliverTeammateMailHere(runtime, db, mail, teammateFrom, link.run_id, delivered)
  }
}

function carriedTeammateMail(payload: string | null): unknown {
  const carried = safeJson(payload)
  return carried && typeof carried === 'object' && TEAMMATE_MAIL_KEY in carried
    ? carried[TEAMMATE_MAIL_KEY]
    : undefined
}

function safeJson(value: string | null): unknown {
  if (value === null) {
    return null
  }
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}
