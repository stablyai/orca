import { createHash, generateKeyPair, randomUUID, sign, type KeyObject } from 'node:crypto'
import { mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  DELIVERY_RECEIPT_LIFETIME_MS,
  DELIVERY_RECEIPT_VERSION,
  deliveryReceiptPath,
  deliveryReceiptPublicKeyPath,
  type DeliveryReceiptFile,
  type DeliveryReceiptPayload
} from './delivery-receipt-contract'
import { deliverySender } from './delivery-sender'

const generateKeyPairAsync = promisify(generateKeyPair)

// A chat id becomes a directory name; anything else could leave the receipts folder.
const SAFE_CHAT_ID = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,199}$/

export type DeliveryReceiptInput = {
  recipientChatId: string
  messageId: string
  sentAt: number
  body: AgentJournalMessageItem
}

type SigningKey = { privateKey: KeyObject; keyId: string }

/** The text a provider is handed: non-empty text blocks joined by `\n`, as
 *  `claudeDispatchMessageContent` (claude-structured-dispatch-content.ts) joins them. */
export function deliveredText(body: Pick<AgentJournalMessageItem, 'blocks'>): string {
  return body.blocks
    .flatMap((block) => (block.type === 'text' && block.text.length > 0 ? [block.text] : []))
    .join('\n')
}

function messageType(body: AgentJournalMessageItem): string {
  const orchestration = body.from?.orchestration
  if (orchestration?.message === 'task') {
    return 'task'
  }
  if (orchestration?.message === 'mail-notice') {
    return orchestration.messages.length === 1
      ? (orchestration.messages[0]!.type ?? 'mail')
      : 'mail-notice'
  }
  return body.from ? 'agent' : 'chat'
}

/**
 * Signs with an Ed25519 key that exists only in this process's memory: it is made at first use and
 * never written, so no file holds it. Its public half is published for hooks at a fixed path.
 */
export class DeliveryReceiptSigner {
  private key: Promise<SigningKey> | null = null
  /** Per chat folder, so a prune never removes a receipt written after it looked. */
  private readonly folders = new Map<string, Promise<unknown>>()

  constructor(
    private readonly userDataPath: string,
    private readonly now: () => number = Date.now
  ) {}

  /** Write the receipt before the provider gets the text, so a hook that runs on it finds it. */
  async write(input: DeliveryReceiptInput): Promise<void> {
    const text = deliveredText(input.body)
    if (!text || !SAFE_CHAT_ID.test(input.recipientChatId)) {
      return
    }
    const { privateKey, keyId } = await this.signingKey()
    const deliveredAt = this.now()
    const textSha256 = createHash('sha256').update(text, 'utf8').digest('hex')
    const payload: DeliveryReceiptPayload = {
      v: DELIVERY_RECEIPT_VERSION,
      messageId: input.messageId,
      sentAt: input.sentAt,
      deliveredAt,
      expiresAt: deliveredAt + DELIVERY_RECEIPT_LIFETIME_MS,
      sender: deliverySender(input.body),
      recipientChatId: input.recipientChatId,
      messageType: messageType(input.body),
      textSha256,
      keyId
    }
    const bytes = Buffer.from(JSON.stringify(payload), 'utf8')
    const file: DeliveryReceiptFile = {
      payload: bytes.toString('base64url'),
      signature: sign(null, bytes, privateKey).toString('base64url')
    }
    const path = deliveryReceiptPath(this.userDataPath, input.recipientChatId, textSha256)
    const folder = dirname(path)
    await this.inFolder(folder, () => writeReplacing(path, `${JSON.stringify(file)}\n`))
    void this.inFolder(folder, () => pruneExpired(folder)).catch(() => undefined)
  }

  private inFolder<T>(folder: string, task: () => Promise<T>): Promise<T> {
    const run = (this.folders.get(folder) ?? Promise.resolve()).catch(() => undefined).then(task)
    const settled = run.catch(() => undefined)
    this.folders.set(folder, settled)
    void settled.then(() => {
      if (this.folders.get(folder) === settled) {
        this.folders.delete(folder)
      }
    })
    return run
  }

  private signingKey(): Promise<SigningKey> {
    this.key ??= (async () => {
      const { privateKey, publicKey } = await generateKeyPairAsync('ed25519')
      const der = publicKey.export({ type: 'spki', format: 'der' })
      const keyId = createHash('sha256').update(der).digest('hex').slice(0, 16)
      const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
      await writeReplacing(deliveryReceiptPublicKeyPath(this.userDataPath), pem)
      return { privateKey, keyId }
    })().catch((error: unknown) => {
      this.key = null
      throw error
    })
    return this.key
  }
}

/** By file time against the wall clock, the one file times are written in. */
async function pruneExpired(directory: string): Promise<void> {
  const now = Date.now()
  for (const name of await readdir(directory)) {
    const path = join(directory, name)
    const info = await stat(path).catch(() => null)
    if (info && now - info.mtimeMs > DELIVERY_RECEIPT_LIFETIME_MS) {
      await rm(path, { force: true })
    }
  }
}

/** A reader sees the old file or the new one, never a partial write. */
async function writeReplacing(path: string, contents: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, contents, { encoding: 'utf8', mode: 0o600 })
    await rename(temporary, path)
  } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
}
