import { resolveRoute } from './directory.js'
import { requireRight, type Device } from './enrollment.js'
import { check } from './protocol.js'
import { day, digest, type Store } from './store.js'
import type { Envelope, Limits, Message, Receipt, Status } from './types.js'

type Chain = {
  rootChainId: string
  maxHops: number
  stoppedAt: number | null
  stoppedByDeviceId: string | null
}
type Link = Pick<
  Envelope,
  'kind' | 'sourcePublicationId' | 'targetPublicationId' | 'conversationId'
> & { hop: number; expiresAt: number; status: Status }

function link(s: Store, m: Envelope, messageId: string) {
  const row = s.get<Link>(
    `SELECT kind,sourcePublicationId,targetPublicationId,conversationId,hop,expiresAt,status
    FROM deliveries WHERE spaceId=:space AND rootChainId=? AND messageId=?`,
    m.rootChainId,
    messageId
  )
  check(
    row &&
      row.targetPublicationId === m.sourcePublicationId &&
      row.conversationId === m.conversationId,
    403,
    'invalid_parent'
  )
  check(row.expiresAt > s.now() && row.status !== 'expired', 410, 'expired')
  return row
}

function extend(s: Store, m: Envelope, limits: Limits) {
  const chain = s.get<Chain>(
    'SELECT maxHops,stoppedAt FROM chains WHERE spaceId=:space AND rootChainId=?',
    m.rootChainId
  )
  if (!m.parentMessageId) {
    check(!chain, 409, 'chain_exists')
    s.run(
      `INSERT INTO chains(spaceId,rootChainId,maxHops,createdAt) VALUES(:space,?,?,?)`,
      m.rootChainId,
      limits.maxHops,
      s.now()
    )
    return { hop: 0, maxHops: limits.maxHops }
  }
  check(chain, 403, 'invalid_parent')
  check(chain.stoppedAt === null, 409, 'chain_stopped')
  const parent = link(s, m, m.parentMessageId)
  const hop = parent.hop + 1
  check(hop <= chain.maxHops, 409, 'hop_limit')
  const count = s.get<{ n: number }>(
    `SELECT count(*) AS n FROM deliveries
    WHERE spaceId=:space AND rootChainId=? AND targetPublicationId=?`,
    m.rootChainId,
    m.targetPublicationId
  )!.n
  check(count < limits.maxVisits, 409, 'visit_limit')
  check(
    !s.get(
      'SELECT 1 FROM deliveries WHERE spaceId=:space AND rootChainId=? AND messageId=?',
      m.rootChainId,
      m.messageId
    ),
    409,
    'duplicate_chain_id'
  )
  if (m.replyTo) {
    const question = link(s, m, m.replyTo)
    check(
      question.kind === 'question' && question.sourcePublicationId === m.targetPublicationId,
      403,
      'invalid_reply'
    )
    check(
      s.run(
        `UPDATE deliveries SET status=?,body=NULL,subject=NULL WHERE spaceId=:space
      AND rootChainId=? AND messageId=? AND status IN ('queued','acked')`,
        m.kind === 'answer' ? 'answered' : 'declined',
        m.rootChainId,
        m.replyTo
      ),
      409,
      'already_replied'
    )
  }
  return { hop, maxHops: chain.maxHops }
}

const receiptFields =
  'd.messageId,d.spaceId,d.sourceDeviceId,d.serverSeq,d.hop,c.maxHops,d.expiresAt'
const joined = 'FROM deliveries d JOIN chains c USING(spaceId,rootChainId) WHERE d.spaceId=:space'

export function send(
  s: Store,
  device: Device,
  m: Envelope,
  limits: Limits
): { receipt: Receipt; notify?: string } {
  requireRight(device, 'send')
  const fingerprint = digest(JSON.stringify(m))
  const old = s.get<Receipt & { fingerprint: string }>(
    `SELECT ${receiptFields},d.fingerprint ${joined}
    AND d.sourceDeviceId=? AND d.messageId=?`,
    device.deviceId,
    m.messageId
  )
  if (old) {
    const { fingerprint: prior, ...receipt } = old
    check(prior === fingerprint, 409, 'message_conflict')
    return { receipt }
  }
  const target = resolveRoute(s, device, m.sourcePublicationId, m.targetPublicationId)
  s.expire()
  const { hop, maxHops } = extend(s, m, limits)
  const bytes = Buffer.byteLength(m.body) + Buffer.byteLength(m.subject)
  const queue = s.get<{ n: number; size: number }>(
    `SELECT count(*) AS n,coalesce(sum(bytes),0) AS size
    FROM deliveries WHERE spaceId=:space AND targetDeviceId=? AND status='queued'`,
    target
  )!
  check(queue.n < 500, 429, 'queue_full')
  check(queue.size + bytes <= 4194304, 507, 'queue_bytes_full')
  const serverSeq = s.sequence()
  const expiresAt = s.now() + day
  s.run(
    `INSERT INTO deliveries(spaceId,sourceDeviceId,messageId,targetDeviceId,rootChainId,parentMessageId,
    conversationId,replyTo,kind,sourcePublicationId,targetPublicationId,subject,body,bytes,fingerprint,
    serverSeq,hop,expiresAt,status) VALUES(:space,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'queued')`,
    device.deviceId,
    m.messageId,
    target,
    m.rootChainId,
    m.parentMessageId ?? null,
    m.conversationId,
    m.replyTo ?? null,
    m.kind,
    m.sourcePublicationId,
    m.targetPublicationId,
    m.subject,
    m.body,
    bytes,
    fingerprint,
    serverSeq,
    hop,
    expiresAt
  )
  return {
    notify: target,
    receipt: {
      messageId: m.messageId,
      sourceDeviceId: device.deviceId,
      spaceId: s.spaceId,
      serverSeq,
      hop,
      maxHops,
      expiresAt
    }
  }
}

export function inbox(s: Store, device: Device, afterStopSeq: number) {
  requireRight(device, 'receive')
  s.expire()
  s.run(
    'UPDATE devices SET lastPollAt=? WHERE spaceId=:space AND deviceId=?',
    s.now(),
    device.deviceId
  )
  const rows = s.all<Message>(
    `SELECT ${receiptFields},d.rootChainId,d.parentMessageId,d.conversationId,
    d.replyTo,d.kind,d.sourcePublicationId,d.targetPublicationId,d.subject,d.body ${joined}
    AND d.targetDeviceId=? AND d.status='queued' AND c.stoppedAt IS NULL ORDER BY d.serverSeq LIMIT 50`,
    device.deviceId
  )
  const messages = rows.map((row): Message => ({
    ...row,
    v: 1,
    parentMessageId: row.parentMessageId ?? undefined,
    replyTo: row.replyTo ?? undefined
  }))
  const stoppedChains = s.all<{ rootChainId: string; stopSeq: number; stoppedAt: number }>(
    `
    SELECT rootChainId,stopSeq,stoppedAt FROM chains c WHERE c.spaceId=:space AND stopSeq>?
    AND EXISTS (SELECT 1 FROM deliveries d WHERE d.spaceId=:space AND d.rootChainId=c.rootChainId
      AND (d.sourceDeviceId=? OR d.targetDeviceId=?)) ORDER BY stopSeq LIMIT 100`,
    afterStopSeq,
    device.deviceId,
    device.deviceId
  )
  return { directoryRevision: s.revision(), stoppedChains, messages }
}

export function ack(s: Store, device: Device, seq: number) {
  requireRight(device, 'receive')
  s.expire()
  const row = s.get<{ status: Status }>(
    `UPDATE deliveries SET body=NULL,subject=NULL,
      status=CASE WHEN status='queued' THEN 'acked' ELSE status END
      WHERE spaceId=:space AND serverSeq=? AND targetDeviceId=? RETURNING status`,
    seq,
    device.deviceId
  )
  check(row, 404, 'not_found')
  return row
}

export function messageStatus(s: Store, device: Device, id: string, source: string | null) {
  s.expire()
  const rows = s.all<Receipt & { status: Status }>(
    `SELECT ${receiptFields},d.status ${joined} AND d.messageId=?
    AND (d.sourceDeviceId=? OR d.targetDeviceId=?) AND (? IS NULL OR d.sourceDeviceId=?) LIMIT 2`,
    id,
    device.deviceId,
    device.deviceId,
    source,
    source
  )
  check(rows.length, 404, 'not_found')
  check(rows.length === 1, 409, 'specify_source_device')
  return rows[0]
}

function participant(s: Store, root: string, deviceId: string) {
  return s.get(
    'SELECT 1 FROM deliveries WHERE spaceId=:space AND rootChainId=? AND (sourceDeviceId=? OR targetDeviceId=?)',
    root,
    deviceId,
    deviceId
  )
}

export function stop(s: Store, root: string, by: string | null) {
  check(by === null || participant(s, root, by), 404, 'not_found')
  const chain = s.get<{ stoppedAt: number | null }>(
    'SELECT stoppedAt FROM chains WHERE spaceId=:space AND rootChainId=?',
    root
  )
  check(chain, 404, 'not_found')
  if (chain.stoppedAt !== null)
    return { rootChainId: root, stopped: true, stoppedAt: chain.stoppedAt }
  const stoppedAt = s.now()
  s.run(
    'UPDATE chains SET stoppedAt=?,stoppedByDeviceId=?,stopSeq=? WHERE spaceId=:space AND rootChainId=?',
    stoppedAt,
    by,
    s.sequence(),
    root
  )
  s.run(
    `UPDATE deliveries SET status='chain_stopped',body=NULL,subject=NULL
    WHERE spaceId=:space AND rootChainId=? AND status='queued'`,
    root
  )
  return { rootChainId: root, stopped: true, stoppedAt }
}

export function summary(s: Store, root: string, deviceId: string) {
  check(participant(s, root, deviceId), 404, 'not_found')
  s.expire()
  const chain = s.get<Chain>(
    'SELECT rootChainId,maxHops,stoppedAt,stoppedByDeviceId FROM chains WHERE spaceId=:space AND rootChainId=?',
    root
  )!
  const messageCount = s.get<{ n: number }>(
    'SELECT count(*) AS n FROM deliveries WHERE spaceId=:space AND rootChainId=?',
    root
  )!.n
  const messages = s.all(
    `SELECT messageId,serverSeq,kind,status,hop,sourcePublicationId,targetPublicationId
    FROM deliveries WHERE spaceId=:space AND rootChainId=? AND (sourceDeviceId=? OR targetDeviceId=?) ORDER BY serverSeq`,
    root,
    deviceId,
    deviceId
  )
  return {
    ...chain,
    stopped: chain.stoppedAt !== null,
    stoppedByDeviceId: chain.stoppedByDeviceId === deviceId ? deviceId : undefined,
    messageCount,
    messages
  }
}
