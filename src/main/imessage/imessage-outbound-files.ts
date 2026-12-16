// Worker-thread iMessage outbound file staging and chat.db delivery confirmation.
import { randomUUID } from 'node:crypto'
import { chmod, copyFile, mkdir, readdir, rm, stat } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { basename, join } from 'node:path'
import { canonicalPeer } from '../../shared/imessage-address'
import type { Reader } from './chat-db-reader'
import { retryRead } from './imessage-retry'
import type { SelfChat } from './imessage-state'
import { requireIMessageHost } from './imessage-switch'
import { runMessagesSend } from './messages-sender'
import { withMessagesSnapshot } from './messages-snapshot'
import { verifyChat } from './verified-chat'

const DELIVERY_SQL = `SELECT m.is_sent, m.is_delivered, m.error, a.transfer_state, a.transfer_name
  FROM message m JOIN chat_message_join j ON j.message_id = m.ROWID
  LEFT JOIN message_attachment_join maj ON maj.message_id = m.ROWID
  LEFT JOIN attachment a ON a.ROWID = maj.attachment_id
  WHERE m.ROWID > ? AND j.chat_id = ? AND m.is_from_me = 1 AND m.cache_has_attachments = 1
  ORDER BY m.ROWID DESC LIMIT 5`

export const safeOutboundFileName = (name: string) =>
  basename(name)
    .replace(/[/\\\0\p{Cc}]/gu, '_')
    .replace(/^\.+/, '')
    .trim() || 'file'
const outboundRoot = () => join(userInfo().homedir, 'Library', 'Messages', '.orca-outbound')

export async function sweepStaleOutboundFiles(
  dir = outboundRoot(),
  maxAgeMs = 600_000,
  now = Date.now()
) {
  for (const { name } of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const full = join(dir, name)
    const info = await stat(full).catch(() => null)
    if (info && now - info.mtimeMs >= maxAgeMs) {
      await rm(full, { recursive: true, force: true }).catch(() => {})
    }
  }
}

export type SendFile = typeof sendSelfChatFile
export async function sendSelfChatFile(
  target: SelfChat,
  sourcePath: string,
  displayName: string,
  outboundDir = outboundRoot()
) {
  requireIMessageHost()
  if (canonicalPeer(target.address) !== target.address) {
    return 'chat' as const
  }
  // Messages/imagent/IMTransferAgent only share sandbox access under ~/Library/Messages/.
  const stagedDir = join(outboundDir, randomUUID())
  const stagedPath = join(stagedDir, safeOutboundFileName(displayName))
  let timedOut = false
  try {
    try {
      await mkdir(stagedDir, { recursive: true, mode: 0o700 })
      await chmod(outboundDir, 0o700).catch(() => {})
      await copyFile(sourcePath, stagedPath)
      await chmod(stagedPath, 0o600)
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
      return code === 'EACCES' || code === 'EPERM' ? ('permission' as const) : ('rejected' as const)
    }
    const outcome = await runMessagesSend(target, { filePath: stagedPath }, 30_000)
    if (outcome === 'timeout') {
      timedOut = true
      throw new Error('IMESSAGE_DELIVERY_UNKNOWN')
    }
    return outcome
  } finally {
    if (!timedOut) {
      await rm(stagedDir, { recursive: true, force: true }).catch(() => {})
    }
  }
}

export const currentChatHigh = (reader: Reader) =>
  withMessagesSnapshot(reader.path, (source) => {
    verifyChat(source.db, reader.target)
    return source.high
  })

function readDelivery(reader: Reader, afterRowId: number, name: string) {
  return withMessagesSnapshot(reader.path, ({ db }) => {
    const rows = db.prepare(DELIVERY_SQL).all(afterRowId, verifyChat(db, reader.target))
    const row = rows.find((r) => r.transfer_name === name) ?? rows[0]
    if (!row) {
      return 'pending' as const
    }
    if (Number(row.error) !== 0 || Number(row.transfer_state) === 6) {
      return 'not-delivered' as const
    }
    return Number(row.is_sent) === 1 || Number(row.is_delivered) === 1
      ? ('sent' as const)
      : ('pending' as const)
  })
}

export async function waitForFileDelivery(
  reader: Reader,
  afterRowId: number,
  name: string,
  options?: { waitMs?: number; pollMs?: number }
) {
  const deadline = Date.now() + (options?.waitMs ?? 8_000)
  for (;;) {
    let status: 'sent' | 'not-delivered' | 'pending' = 'pending'
    try {
      status = retryRead(() => readDelivery(reader, afterRowId, name))
    } catch {}
    if (status !== 'pending' || Date.now() >= deadline) {
      return status
    }
    await new Promise((r) => setTimeout(r, options?.pollMs ?? 250))
  }
}
