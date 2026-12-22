// Worker-thread iMessage outbound file staging, chat.db delivery confirmation, and stale cleanup.
import { randomUUID } from 'node:crypto'
import { copyFile, lstat, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { Reader } from './chat-db-reader'
import { retryRead } from './imessage-retry'
import { runMessagesSend } from './messages-sender'
import { withMessagesSnapshot } from './messages-snapshot'
import { verifyChat } from './verified-chat'

const OUTBOUND_DIR = '.orca-outbound'
const OWNED_MARKER = '.orca-owned'
const UUID_DIR = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const STALE_MS = 10 * 60_000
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

async function verifyOwnedRoot(root: string, create: boolean): Promise<boolean> {
  const info = await lstat(root).catch(() => null)
  if (!info) {
    if (!create) {
      return false
    }
    await mkdir(root, { mode: 0o700 })
    await writeFile(join(root, OWNED_MARKER), '', { flag: 'wx', mode: 0o600 })
    return true
  }
  const marker =
    info.isDirectory() && !info.isSymbolicLink()
      ? await lstat(join(root, OWNED_MARKER)).catch(() => null)
      : null
  return Boolean(marker?.isFile() && !marker.isSymbolicLink())
}

export async function sweepStaleOutboundFiles(messagesDir: string) {
  const root = join(messagesDir, OUTBOUND_DIR)
  if (!(await verifyOwnedRoot(root, false))) {
    return
  }
  const now = Date.now()
  for (const name of await readdir(root).catch(() => [])) {
    const full = join(root, name)
    const info = UUID_DIR.test(name) ? await lstat(full).catch(() => null) : null
    if (info?.isDirectory() && !info.isSymbolicLink() && now - info.mtimeMs >= STALE_MS) {
      await rm(full, { recursive: true, force: true }).catch(() => {})
    }
  }
}

async function waitForFileDelivery(reader: Reader, afterRowId: number, name: string, size: number) {
  // Scale wait with file size (10 s base + 1 s/MB, capped at 60 s) so ~40-50 MB uploads settle.
  const deadline = Date.now() + Math.min(60_000, 10_000 + Math.ceil(size / (1024 * 1024)) * 1_000)
  for (;;) {
    let status: 'sent' | 'not-delivered' | 'pending' = 'pending'
    try {
      status = retryRead(() =>
        withMessagesSnapshot(reader.path, ({ db }) => {
          const row = db
            .prepare(DELIVERY_SQL)
            .all(afterRowId, verifyChat(db, reader.target))
            .find((r) => r.transfer_name === name)
          return !row
            ? 'pending'
            : Number(row.error) !== 0 || Number(row.transfer_state) === 6
              ? 'not-delivered'
              : Number(row.is_sent) === 1 || Number(row.is_delivered) === 1
                ? 'sent'
                : 'pending'
        })
      )
    } catch {}
    if (status !== 'pending' || Date.now() >= deadline) {
      return status
    }
    await new Promise((r) => setTimeout(r, 250))
  }
}

export type SendFile = typeof sendSelfChatFile

export async function sendSelfChatFile(
  reader: Reader,
  afterRowId: number,
  sourcePath: string,
  displayName: string
) {
  // Messages/imagent/IMTransferAgent only share sandbox access under ~/Library/Messages/.
  const root = join(dirname(reader.path), OUTBOUND_DIR)
  const name = safeOutboundFileName(displayName)
  const stagedDir = join(root, randomUUID())
  const stagedPath = join(stagedDir, name)
  let sizeBytes = 0
  try {
    if (!(await verifyOwnedRoot(root, true))) {
      return 'permission' as const
    }
    await mkdir(stagedDir, { mode: 0o700 })
    await copyFile(sourcePath, stagedPath)
    sizeBytes = (await stat(stagedPath)).size
  } catch (error) {
    await rm(stagedDir, { recursive: true, force: true }).catch(() => {})
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    return code === 'EACCES' || code === 'EPERM' ? ('permission' as const) : ('rejected' as const)
  }
  const refused = await runMessagesSend(reader.target, { filePath: stagedPath }, 30_000)
  if (refused) {
    await rm(stagedDir, { recursive: true, force: true }).catch(() => {})
    return refused
  }
  const status = await waitForFileDelivery(reader, afterRowId, name, sizeBytes)
  if (status === 'pending') {
    return 'uncertain' as const
  }
  await rm(stagedDir, { recursive: true, force: true }).catch(() => {})
  return status === 'not-delivered' ? ('rejected' as const) : undefined
}
