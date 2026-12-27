import type { IMessageProblem } from '#shared/connector-imessage-contract'
import { createHmac } from 'node:crypto'
import type SyncDatabase from '../sqlite/sync-database'
import { scan, verifySendTarget, type Reader, type SelfRow } from './chat-db-reader'
import type { SendFile } from './imessage-outbound-files'
import { DELIVERY_UNKNOWN, connectionKey, transaction, type SelfChat } from './imessage-state'
import { readProblem, retryRead } from './imessage-retry'
import { IMESSAGE_CHOICE, isIMessageStop } from './imessage-inbound-controls'
import { requireIMessageHost } from './imessage-switch'

const ECHO_TTL_MS = 3 * 60_000
const EARLY_SKEW = 1000
const PAIR_SKEW = 1000
// A photo's two copies are dated apart by its upload; one minute matches the longest file-send wait.
const PHOTO_PAIR_SKEW = 60_000
const MAX_PER_MINUTE = 20

function normalizeForComparison(text: string): string {
  const unified = text.replaceAll('\r\n', '\n').replaceAll('\r', '\n')
  let start = 0
  while (
    start < unified.length &&
    [0, 0xfeff, 0xfffd, 0xfffe, 0xffff].includes(unified.charCodeAt(start))
  ) {
    start++
  }
  return unified.slice(start).normalize('NFC')
}

export function digest(secret: Uint8Array, text: string, photo = false): string {
  return createHmac('sha256', secret)
    .update(photo ? 'photo:' : 'text:')
    .update(normalizeForComparison(text))
    .digest('hex')
}

function match(
  state: SyncDatabase,
  row: SelfRow,
  secret: Uint8Array,
  signature: string,
  dedicated: boolean
) {
  const hash = digest(secret, row.text, row.photo)
  if (!dedicated) {
    const pairSkew = row.photo ? PHOTO_PAIR_SKEW : PAIR_SKEW
    // Use creation time so a late scan can still reconcile a timely echo.
    const echoes = state
      .prepare(`SELECT reply, outgoing, incoming FROM attempt
    WHERE digest=? AND sent>? AND sent<=? AND (outgoing IS NULL OR incoming IS NULL) LIMIT 2`)
      .all(hash, row.created - ECHO_TTL_MS, row.created + EARLY_SKEW)
    // Oldest first: the newer copy still has longer to meet its own partner.
    const companions = state
      .prepare(`SELECT key FROM request WHERE digest=? AND direction<>?
    AND created BETWEEN ? AND ? AND companion IS NULL
    ORDER BY created LIMIT 2`)
      .all(hash, Number(row.fromMe), row.created - pairSkew, row.created + pairSkew)
    if (echoes.length) {
      const echo = echoes[0]
      const otherKey = row.fromMe ? echo.incoming : echo.outgoing
      const otherTime =
        otherKey && state.prepare('SELECT created FROM observed WHERE key=?').get(otherKey)?.created
      if (
        echoes.length > 1 ||
        companions.length ||
        (row.fromMe ? echo.outgoing : echo.incoming) ||
        (typeof otherTime === 'number' && Math.abs(otherTime - row.created) > PAIR_SKEW)
      ) {
        throw new Error('IMESSAGE_AMBIGUOUS_ECHO')
      }
      state
        .prepare(
          row.fromMe
            ? 'UPDATE attempt SET outgoing=? WHERE reply=?'
            : 'UPDATE attempt SET incoming=? WHERE reply=?'
        )
        .run(row.key, echo.reply)
      return 'echo'
    }
    const normalized = normalizeForComparison(row.text)
    if (
      (signature && normalized.startsWith(signature)) ||
      (normalized.startsWith('[') &&
        state.prepare('SELECT 1 FROM attempt WHERE digest=?').get(hash))
    ) {
      throw new Error('IMESSAGE_UNMATCHED_REPLY')
    }
    // Photos sharing a caption may pair crosswise: each still leaves exactly one request.
    if (companions.length > 1 && !row.photo) {
      throw new Error('IMESSAGE_AMBIGUOUS_PAIR')
    }
    if (companions.length) {
      state.prepare('UPDATE request SET companion=? WHERE key=?').run(row.key, companions[0].key)
      return 'paired'
    }
  }
  state
    .prepare('INSERT INTO request VALUES(?,?,?,?,NULL)')
    .run(row.key, hash, Number(row.fromMe), row.created)
  state.prepare('INSERT INTO pending VALUES(?)').run(row.key)
  const stop = isIMessageStop(row.text)
  if (stop || IMESSAGE_CHOICE.test(row.text)) {
    state.prepare('INSERT INTO pending_control VALUES(?,?)').run(row.key, Number(stop))
  }
  return 'request'
}

export function readSelfChat(reader: Reader, now: number, signature: string) {
  requireIMessageHost()
  const requests: SelfRow[] = []
  let echoes = 0
  let paired = 0
  const result = scan(reader, now, (row, secret) => {
    const disposition = match(
      reader.state,
      row,
      secret,
      signature,
      Boolean(reader.target.dedicatedAccount)
    )
    if (disposition === 'request') {
      requests.push(row)
    } else if (disposition === 'echo') {
      echoes++
    } else {
      paired++
    }
  })
  return { ...result, requests, echoes, paired }
}

export type Reply =
  | { request?: string; id: string; text: string; file?: undefined }
  | { request?: string; id: string; file: { path: string; name: string }; text?: undefined }
export type Send = (
  target: SelfChat,
  text: string
) => Promise<void | IMessageProblem | 'permission'>

export async function attemptReply(
  reader: Reader,
  reply: Reply,
  send: Send,
  now: number,
  maxSends: number,
  sendFile?: SendFile
) {
  const { state, connection } = reader
  const target = { ...reader.target }
  const { id, request, file } = reply
  if (
    !id ||
    (file
      ? !sendFile || !file.path || !file.name || `${file.path}${file.name}`.includes('\0')
      : !reply.text.trim() || reply.text.includes('\0') || Buffer.byteLength(reply.text) > 4096)
  ) {
    return 'not-ready'
  }
  let high = 0
  const outcome = transaction(state, () => {
    const secret = connectionKey(state, connection, target)
    if (
      !state
        .prepare('SELECT 1 FROM checkpoint WHERE generation=? AND paused=0')
        .get(connection.generation)
    ) {
      return 'paused'
    }
    const prior = state.prepare('SELECT outcome FROM attempt WHERE reply=?').get(id)
    if (prior) {
      return prior.outcome === 'uncertain' ? 'uncertain' : 'already-attempted'
    }
    let requestKey: string | null = null
    if (request !== undefined) {
      const found = state.prepare('SELECT key FROM request WHERE key=?').get(request)?.key
      if (typeof found !== 'string') {
        return 'unknown-request'
      }
      requestKey = found
    }
    const usage = state
      .prepare(
        'SELECT used AS total, (SELECT max(sent) FROM attempt) AS latest FROM send_budget WHERE generation=?'
      )
      .get(connection.generation)
    if (!Number.isSafeInteger(maxSends) || Number(usage?.total ?? 0) >= maxSends) {
      return 'exhausted'
    }
    if (typeof usage?.latest === 'number' && now - usage.latest < 2000) {
      return 'deferred'
    }
    const recent = state.prepare('SELECT count(*) AS n FROM attempt WHERE sent>?').get(now - 60_000)
    if (Number(recent?.n) >= MAX_PER_MINUTE) {
      return 'deferred'
    }
    const hash = file
      ? createHmac('sha256', secret).update('file:').update(id).digest('hex')
      : digest(secret, reply.text)
    if (
      !file &&
      !target.dedicatedAccount &&
      state
        .prepare(`SELECT 1 FROM attempt WHERE digest=? AND sent>? AND
      (outgoing IS NULL OR incoming IS NULL)`)
        .get(hash, now - ECHO_TTL_MS)
    ) {
      return 'deferred'
    }
    try {
      high = retryRead(() => verifySendTarget(reader))
    } catch (error) {
      if (error instanceof Error && error.message === 'IMESSAGE_BUSY') {
        return 'deferred'
      }
      return readProblem(error) ?? 'database'
    }
    state
      .prepare('INSERT INTO attempt (reply, request, digest, sent, outcome) VALUES(?,?,?,?,?)')
      .run(id, requestKey, hash, now, file ? 'uncertain' : null)
    state
      .prepare(
        'INSERT INTO send_budget VALUES (?,1) ON CONFLICT(generation) DO UPDATE SET used=used+1'
      )
      .run(connection.generation)
    return 'reserved'
  })
  if (outcome !== 'reserved') {
    return outcome
  }
  try {
    requireIMessageHost()
    const refused = file
      ? await sendFile!(reader, high, file.path, file.name)
      : await send(target, reply.text)
    if (refused === 'uncertain') {
      return refused
    }
    if (refused) {
      transaction(state, () => {
        state.prepare('DELETE FROM attempt WHERE reply=?').run(id)
        state
          .prepare('UPDATE send_budget SET used=used-1 WHERE generation=?')
          .run(connection.generation)
      })
      return refused
    }
    if (file) {
      state.prepare("UPDATE attempt SET outcome='submitted' WHERE reply=?").run(id)
    }
    return 'submitted'
  } catch {
    state
      .prepare('UPDATE checkpoint SET paused=? WHERE generation=?')
      .run(DELIVERY_UNKNOWN, connection.generation)
    return 'unknown'
  }
}
