// A deleted bot's footprint at Composio: its sign-ins and triggers. Kept in a list on disk, with the
// project its sign-ins were made in, until that project's key confirms it's gone; so a bot deleted
// while the key was unusable, or before switching projects, is cleaned up later. A project is named
// by its key's fingerprint, so a regenerated key looks like another project: every key removes what
// it can see of a listed bot, and only its own project's key, or one shown to reach it, drops it.
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { composioUserOfBot } from '../../shared/composio/composio-apps'
import type { ComposioApi } from './composio-api'
import { composioKeyEnvelopeFile } from './composio-key-store'
import { ComposioSavedFile } from './composio-saved-file'

/** The bot, and its project named by its key's fingerprint; null when no key was known. A key that
 *  couldn't be read leaves a session of its project instead, or without one a time to stop trying. */
const Entry = lazyZodSchema(() =>
  z.object({
    botId: z.string().min(1),
    project: z.string().nullable(),
    session: z.string().optional(),
    until: z.number().optional()
  })
)
type Entry = z.infer<typeof Entry>
const UNKNOWN_PROJECT_TRIES_MS = 30 * 24 * 60 * 60_000
const PendingFile = lazyZodSchema(() => z.object({ bots: z.array(Entry) }))

/** Next to the key, on the host that runs the bots. */
export const composioCleanupFile = (): string =>
  join(dirname(composioKeyEnvelopeFile().path), 'composio-pending-cleanup.json')

/** Names a key's project without keeping the key; a project key can read no project id. */
export const composioProjectOf = (key: string): string =>
  createHash('sha256').update(key).digest('hex').slice(0, 16)

/** Signs the user out of every app and deletes every trigger it had; whether it had any. */
export async function removeComposioUser(api: ComposioApi, userId: string): Promise<boolean> {
  const triggers = await api.triggers(userId)
  for (const trigger of triggers) {
    await api.deleteTrigger(trigger.id)
  }
  const connections = await api.connections(userId)
  for (const connection of connections) {
    await api.disconnect(connection.id)
  }
  return triggers.length + connections.length > 0
}

/** Whether `api`'s key is done with a bot listed without a project, having found nothing of it. */
async function isUnnamedDone(api: ComposioApi, { session, until }: Entry): Promise<boolean> {
  return session ? api.refreshSession(session) : until === undefined || Date.now() >= until
}

export class ComposioCleanup {
  private readonly saved: ComposioSavedFile<{ bots: Entry[] }>

  constructor(file: string) {
    this.saved = new ComposioSavedFile(file, PendingFile, { bots: [] })
  }

  /** The listed bots; none while the list can't be read. */
  async pending(): Promise<Entry[]> {
    try {
      return (await this.saved.read()).bots
    } catch (error) {
      console.warn('[composio] could not read the deleted bots to clean up', error)
      return []
    }
  }

  /** Lists a bot whose key can't be read, by a session saved under that key if there is one. */
  async addUnreadable(botId: string, session: string | null): Promise<void> {
    const named = session ? { session } : { until: Date.now() + UNKNOWN_PROJECT_TRIES_MS }
    await this.add({ botId, project: null, ...named })
  }

  /** Lists the bot; a list that can't be read is left alone, and the bot's delete still goes on. */
  async add(entry: Entry): Promise<void> {
    try {
      await this.saved.read()
    } catch (error) {
      console.warn('[composio] could not list a deleted bot to clean up', error)
      return
    }
    await this.saved.update(({ bots }) =>
      bots.some((listed) => listed.botId === entry.botId) ? null : { bots: [...bots, entry] }
    )
  }

  /** Cleans up every listed bot that's gone, as far as this key sees; its own project's are done. */
  async drain(api: ComposioApi, key: string, live: (botId: string) => boolean): Promise<void> {
    const project = composioProjectOf(key)
    const done = new Set<string>()
    for (const entry of await this.pending()) {
      if (live(entry.botId)) {
        continue
      }
      try {
        const found = await removeComposioUser(api, composioUserOfBot(entry.botId))
        if (
          entry.project === project ||
          (entry.project === null && (found || (await isUnnamedDone(api, entry))))
        ) {
          done.add(entry.botId)
        }
      } catch (error) {
        console.warn('[composio] cleaning up a deleted bot failed; trying again later', error)
      }
    }
    // From the list as it is now, so a bot listed during the pass stays for the next one.
    if (done.size > 0) {
      await this.saved.update(({ bots }) => ({
        bots: bots.filter((entry) => !done.has(entry.botId))
      }))
    }
  }

  /** `from`'s key was shown to reach `to`'s project (a regenerated key): its entries are `to`'s. */
  async relabel(from: string, to: string): Promise<void> {
    if (from !== to && (await this.pending()).some((entry) => entry.project === from)) {
      await this.saved.update(({ bots }) => ({
        bots: bots.map((entry) => (entry.project === from ? { ...entry, project: to } : entry))
      }))
    }
  }
}
