import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { errnoCodeOrUnknown } from '../../../shared/errors/errno-code'
import { writeOwnerOnlyFileDurable } from '../../filesystem/owner-only-durable-file-write'
import { loadWindowsSecurityAsync } from '../../../shared/secure-storage/windows-security-addon'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'

const Client = lazyZodSchema(() =>
  z.object({ id: z.string(), name: z.string(), digest: z.string() })
)
const Publication = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    botId: z.string(),
    baseUrl: z.string(),
    description: z.string(),
    clients: z.array(Client)
  })
)
const Context = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    publicationId: z.string(),
    clientId: z.string(),
    sessionId: z.string(),
    runtime: z.string().optional()
  })
)
const Receipt = lazyZodSchema(() =>
  z.object({
    key: z.string(),
    publicationId: z.string(),
    clientId: z.string(),
    fingerprint: z.string(),
    contextId: z.string(),
    replyId: z.string(),
    reply: z.string().optional(),
    input: z.string().optional(),
    error: z.string().optional()
  })
)
const State = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    publications: z.array(Publication),
    contexts: z.array(Context),
    receipts: z.array(Receipt)
  })
)
export type A2aPublication = z.infer<typeof Publication>
export type A2aContext = z.infer<typeof Context>
export type A2aReceipt = z.infer<typeof Receipt>
export const a2aDigest = (value: string): string => createHash('sha256').update(value).digest('hex')

export class BotA2aStore {
  private failed = false
  private state: z.infer<typeof State>
  private readonly path: string
  private readonly listeners = new Set<() => void>()

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private tail: Promise<unknown> = Promise.resolve()

  private constructor(directory: string, state: z.infer<typeof State>) {
    this.path = join(directory, 'bot-a2a.json')
    this.state = state
  }

  static async open(directory: string): Promise<BotA2aStore> {
    if (process.platform === 'win32' && 'error' in (await loadWindowsSecurityAsync())) {
      throw new Error('A2A requires owner-only file permissions')
    }
    try {
      return new BotA2aStore(
        directory,
        State.parse(JSON.parse(await readFile(join(directory, 'bot-a2a.json'), 'utf8')))
      )
    } catch (error) {
      if (errnoCodeOrUnknown(error) !== 'ENOENT') {
        throw error
      }
      return new BotA2aStore(directory, {
        version: 1,
        publications: [],
        contexts: [],
        receipts: []
      })
    }
  }

  private update<T>(change: () => Promise<T>): Promise<T> {
    const result = this.tail.then(() => {
      if (this.failed) {
        throw new Error('A2A persistence is unavailable; restart the host')
      }
      return change()
    })
    this.tail = result.catch(() => undefined)
    return result
  }

  private async save(next: z.infer<typeof State>): Promise<void> {
    try {
      await writeOwnerOnlyFileDurable(this.path, JSON.stringify(next))
    } catch (error) {
      this.failed = true
      for (const listener of this.listeners) {
        listener()
      }
      throw error
    }
    this.state = next
    for (const listener of this.listeners) {
      listener()
    }
  }

  publication(botId: string): A2aPublication | undefined {
    if (this.failed) {
      return undefined
    }
    return this.state.publications.find((entry) => entry.botId === botId)
  }

  publish(botId: string, baseUrl: string, description: string): Promise<A2aPublication> {
    return this.update(async () => {
      if (this.publication(botId)) {
        throw new Error('Unpublish before changing the endpoint')
      }
      const publication = { id: randomUUID(), botId, baseUrl, description, clients: [] }
      await this.save({ ...this.state, publications: [...this.state.publications, publication] })
      return publication
    })
  }

  unpublish(botId: string): Promise<void> {
    return this.update(async () => {
      const id = this.publication(botId)?.id
      const contexts = this.state.contexts.filter((entry) => entry.publicationId !== id)
      await this.save({
        ...this.state,
        publications: this.state.publications.filter((entry) => entry.botId !== botId),
        contexts,
        receipts: this.state.receipts.filter((entry) => entry.publicationId !== id)
      })
    })
  }

  createClient(botId: string, name: string): Promise<{ id: string; token: string }> {
    return this.update(async () => {
      const publication = this.publication(botId)
      if (!publication) {
        throw new Error('Bot is not published')
      }
      if (publication.clients.length >= 20) {
        throw new Error('Client limit reached')
      }
      const token = randomBytes(32).toString('base64url')
      const client = { id: randomUUID(), name, digest: a2aDigest(token) }
      await this.save({
        ...this.state,
        publications: this.state.publications.map((entry) =>
          entry === publication ? { ...entry, clients: [...entry.clients, client] } : entry
        )
      })
      return { id: client.id, token }
    })
  }

  revokeClient(botId: string, clientId: string): Promise<void> {
    return this.update(async () => {
      const publicationId = this.publication(botId)?.id
      const contexts = this.state.contexts.filter(
        (entry) => entry.publicationId !== publicationId || entry.clientId !== clientId
      )
      await this.save({
        ...this.state,
        contexts,
        receipts: this.state.receipts.filter(
          (entry) => entry.publicationId !== publicationId || entry.clientId !== clientId
        ),
        publications: this.state.publications.map((entry) =>
          entry.botId === botId
            ? { ...entry, clients: entry.clients.filter((client) => client.id !== clientId) }
            : entry
        )
      })
    })
  }

  authenticate(
    botId: string,
    token: string
  ): { publication: A2aPublication; clientId: string } | null {
    const publication = this.publication(botId)
    const digest = Buffer.from(a2aDigest(token))
    const client = publication?.clients.find((entry) => {
      const expected = Buffer.from(entry.digest)
      return expected.length === digest.length && timingSafeEqual(expected, digest)
    })
    return publication && client ? { publication, clientId: client.id } : null
  }

  authorized(publication: A2aPublication, clientId: string): boolean {
    const current = this.publication(publication.botId)
    return (
      current?.id === publication.id && current.clients.some((client) => client.id === clientId)
    )
  }

  context(id: string, publicationId: string, clientId: string): A2aContext | undefined {
    return this.state.contexts.find(
      (entry) =>
        entry.id === id && entry.publicationId === publicationId && entry.clientId === clientId
    )
  }

  conversation(context: A2aContext): { user: string; assistant: string }[] {
    const turns = this.state.receipts.filter(
      (entry) =>
        entry.contextId === context.id &&
        entry.publicationId === context.publicationId &&
        entry.clientId === context.clientId &&
        entry.reply !== undefined
    )
    if (turns.some((entry) => entry.input === undefined)) {
      throw new Error('This context predates portable conversation history; start a new context')
    }
    const result: { user: string; assistant: string }[] = []
    let size = 0
    for (const entry of turns.toReversed()) {
      size += entry.input!.length + entry.reply!.length
      if (size > 96_000) {
        break
      }
      result.unshift({ user: entry.input!, assistant: entry.reply! })
    }
    return result
  }

  receipt(key: string): A2aReceipt | undefined {
    return this.state.receipts.find((entry) => entry.key === key)
  }

  admit(context: A2aContext, receipt: A2aReceipt): Promise<void> {
    return this.update(async () => {
      const publication = this.state.publications.find(
        (entry) => entry.id === context.publicationId
      )
      if (!publication?.clients.some((client) => client.id === context.clientId)) {
        throw new Error('Access was revoked')
      }
      const owned = this.state.contexts.filter(
        (entry) =>
          entry.publicationId === context.publicationId && entry.clientId === context.clientId
      )
      const ids = new Set(owned.map((entry) => entry.id))
      if (
        this.state.receipts.filter(
          (entry) =>
            entry.publicationId === context.publicationId && entry.clientId === context.clientId
        ).length >= 100 ||
        (!ids.has(context.id) && owned.length >= 25)
      ) {
        throw new Error('Client history limit reached; replace this client key to reset')
      }
      await this.save({
        ...this.state,
        contexts: this.state.contexts.some((entry) => entry.id === context.id)
          ? this.state.contexts.map((entry) => (entry.id === context.id ? context : entry))
          : [...this.state.contexts, context],
        receipts: [...this.state.receipts, receipt]
      })
    })
  }

  async pruneBots(botIds: ReadonlySet<string>): Promise<void> {
    for (const publication of this.state.publications) {
      if (!botIds.has(publication.botId)) {
        await this.unpublish(publication.botId)
      }
    }
  }

  settle(
    key: string,
    result: { reply: string } | { error: string },
    failedFreshContext?: string
  ): Promise<void> {
    return this.update(async () => {
      await this.save({
        ...this.state,
        contexts: failedFreshContext
          ? this.state.contexts.filter((entry) => entry.id !== failedFreshContext)
          : this.state.contexts,
        receipts: this.state.receipts.map((entry) =>
          entry.key === key ? { ...entry, ...result } : entry
        )
      })
    })
  }
}
