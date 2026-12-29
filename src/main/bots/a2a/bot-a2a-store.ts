import { portableConversation, minimizeReceiptInputs } from './bot-a2a-history'
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { errnoCodeOrUnknown } from '#shared/errors/errno-code'
import { writeOwnerOnlyFileDurable } from '../../filesystem/owner-only-durable-file-write'
import { loadWindowsSecurityAsync } from '#shared/secure-storage/windows-security-addon'

import {
  State,
  interruptedA2aSettlement,
  type A2aState,
  type A2aPublication,
  type A2aContext,
  type A2aReceipt
} from './bot-a2a-state'
export type { A2aPublication, A2aContext, A2aReceipt } from './bot-a2a-state'
export const a2aDigest = (value: string): string => createHash('sha256').update(value).digest('hex')

export class BotA2aAdmissionError extends Error {}

export type LegacyA2aState = { directory: string; botIds: () => ReadonlySet<string> }

async function readA2aState(directory: string): Promise<A2aState | undefined> {
  let json: string
  try {
    json = await readFile(join(directory, 'bot-a2a.json'), 'utf8')
  } catch (error) {
    if (errnoCodeOrUnknown(error) === 'ENOENT') {
      return undefined
    }
    throw error
  }
  return State.parse(JSON.parse(json))
}

async function readLegacyA2aState(legacy: LegacyA2aState): Promise<A2aState | undefined> {
  const state = await readA2aState(legacy.directory)
  if (!state) {
    return undefined
  }
  const botIds = legacy.botIds()
  const publications = state.publications.filter((publication) => botIds.has(publication.botId))
  const publicationIds = new Set(publications.map((publication) => publication.id))
  return {
    ...state,
    publications,
    contexts: state.contexts.filter((context) => publicationIds.has(context.publicationId)),
    receipts: state.receipts.filter((receipt) => publicationIds.has(receipt.publicationId))
  }
}

export class BotA2aStore {
  private failed = false
  private state: A2aState
  private readonly path: string
  private readonly listeners = new Set<() => void>()

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private tail: Promise<unknown> = Promise.resolve()

  private constructor(directory: string, state: A2aState) {
    this.path = join(directory, 'bot-a2a.json')
    this.state = state
  }

  static async open(directory: string, legacy?: LegacyA2aState): Promise<BotA2aStore> {
    if (process.platform === 'win32' && 'error' in (await loadWindowsSecurityAsync())) {
      throw new Error('A2A requires owner-only file permissions')
    }
    const current = await readA2aState(directory)
    const stored = current ?? (legacy && (await readLegacyA2aState(legacy)))
    if (!stored) {
      return new BotA2aStore(directory, {
        version: 1,
        publications: [],
        contexts: [],
        receipts: []
      })
    }
    const recovered = interruptedA2aSettlement(stored)
    if (recovered !== current) {
      await writeOwnerOnlyFileDurable(join(directory, 'bot-a2a.json'), JSON.stringify(recovered))
    }
    return new BotA2aStore(directory, recovered)
  }

  private update<T>(change: () => Promise<T>): Promise<T> {
    const result = this.tail.then(() => {
      if (this.failed) {
        throw new BotA2aAdmissionError('A2A persistence is unavailable; restart the host')
      }
      return change()
    })
    this.tail = result.catch(() => undefined)
    return result
  }

  private async save(
    next: A2aState,
    settlement?: { key: string; wanted: () => boolean }
  ): Promise<boolean> {
    if (settlement && !settlement.wanted()) {
      return false
    }
    try {
      if (settlement) {
        await writeOwnerOnlyFileDurable(
          this.path,
          JSON.stringify(interruptedA2aSettlement(this.state, settlement.key))
        )
        if (!settlement.wanted()) {
          return false
        }
      }
      // The final authorization check is the commit decision; publish only after durable commit.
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
    return true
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
      const publication = this.publication(botId)
      if (publication) {
        await this.removePublications(new Set([publication.id]))
      }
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

  hasSession(sessionId: string): boolean {
    return this.state.contexts.some((entry) => entry.sessionId === sessionId)
  }

  conversation(context: A2aContext): { user: string; assistant: string }[] {
    return portableConversation(this.state.receipts, context)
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
        throw new BotA2aAdmissionError('Access was revoked')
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
        throw new BotA2aAdmissionError(
          'Client history limit reached; replace this client key to reset'
        )
      }
      await this.save({
        ...this.state,
        contexts: this.state.contexts.some((entry) => entry.id === context.id)
          ? this.state.contexts
          : [...this.state.contexts, context],
        receipts: [...this.state.receipts, receipt]
      })
    })
  }

  async pruneBots(botIds: ReadonlySet<string>): Promise<void> {
    const ids = new Set(
      this.state.publications.filter((entry) => !botIds.has(entry.botId)).map((entry) => entry.id)
    )
    if (ids.size) {
      await this.update(() => this.removePublications(ids))
    }
  }

  private async removePublications(ids: ReadonlySet<string>): Promise<void> {
    const publications = this.state.publications.filter((entry) => !ids.has(entry.id))
    if (publications.length !== this.state.publications.length) {
      await this.save({
        ...this.state,
        publications,
        contexts: this.state.contexts.filter((entry) => !ids.has(entry.publicationId)),
        receipts: this.state.receipts.filter((entry) => !ids.has(entry.publicationId))
      })
    }
  }

  settle(
    key: string,
    result: { reply: string; input?: string } | { error: string },
    failedFreshContext?: string,
    committedContext?: A2aContext,
    wanted?: () => boolean
  ): Promise<void> {
    return this.update(async () => {
      const committed = await this.save(
        {
          ...this.state,
          contexts: failedFreshContext
            ? this.state.contexts.filter((entry) => entry.id !== failedFreshContext)
            : this.state.contexts.map((entry) =>
                committedContext && entry.id === committedContext.id ? committedContext : entry
              ),
          receipts: minimizeReceiptInputs(
            this.state.receipts.map((entry) =>
              entry.key === key
                ? { ...entry, reply: undefined, error: undefined, ...result }
                : entry
            )
          )
        },
        wanted ? { key, wanted } : undefined
      )
      if (!committed) {
        throw new Error('Access was revoked during settlement')
      }
    })
  }
}
