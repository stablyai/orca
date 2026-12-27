// A deleted bot's footprint at Composio: its sign-ins and triggers. Kept in a list on disk, with the
// project its sign-ins were made in, until that project's key confirms it's gone; so a bot deleted
// while the key was unusable, or before switching projects, is cleaned up later. A project is named
// by its key's fingerprint, so a regenerated key looks like another project: every key removes what
// it can see of a listed bot, and only its own project's key, or one shown to reach it, drops it. A
// bot listed without a project stays listed, and each key cleans it up once.
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { composioUserOfBot } from '../../shared/composio/composio-apps'
import type { ComposioApi } from './composio-api'
import { composioKeyEnvelopeFile } from './composio-key-store'
import { ComposioSavedFile } from './composio-saved-file'

/** The bot, and its project named by its key's fingerprint; null when no key was known.
 *  `tried` names the keys that already removed all they could see of a bot without a project. */
const Entry = lazyZodSchema(() =>
  z.object({
    botId: z.string().min(1),
    project: z.string().nullable(),
    tried: z.array(z.string()).optional()
  })
)
type Entry = z.infer<typeof Entry>
const PendingFile = lazyZodSchema(() => z.object({ bots: z.array(Entry) }))

/** Next to the key, on the host that runs the bots. */
export const composioCleanupFile = (): string =>
  join(dirname(composioKeyEnvelopeFile().path), 'composio-pending-cleanup.json')

/** Names a key's project without keeping the key; a project key can read no project id. */
export const composioProjectOf = (key: string): string =>
  createHash('sha256').update(key).digest('hex').slice(0, 16)

/** Signs the user out of every app and deletes every trigger it had. */
export async function removeComposioUser(api: ComposioApi, userId: string): Promise<void> {
  for (const trigger of await api.triggers(userId)) {
    await api.deleteTrigger(trigger.id)
  }
  for (const connection of await api.connections(userId)) {
    await api.disconnect(connection.id)
  }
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
    const tried = new Set<string>()
    for (const entry of await this.pending()) {
      if (live(entry.botId) || (entry.project === null && entry.tried?.includes(project))) {
        continue
      }
      try {
        await removeComposioUser(api, composioUserOfBot(entry.botId))
        if (entry.project === project) {
          done.add(entry.botId)
        } else if (entry.project === null) {
          tried.add(entry.botId)
        }
      } catch (error) {
        console.warn('[composio] cleaning up a deleted bot failed; trying again later', error)
      }
    }
    // From the list as it is now, so a bot listed during the pass stays for the next one.
    if (done.size > 0 || tried.size > 0) {
      await this.saved.update(({ bots }) => ({
        bots: bots
          .filter((entry) => !done.has(entry.botId))
          .map((entry) =>
            tried.has(entry.botId)
              ? { ...entry, tried: [...new Set(entry.tried).add(project)] }
              : entry
          )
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
