// Whose Home each bot's Composio setup is in, kept across restarts so its later cards and turns
// (a sign-in that finishes, an expired one) land in the chat of whoever started it. A file of its
// own: builds before it never read it, and one it can't read holds nothing. Read once and written
// in order, off the main thread's file calls.
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import type { BotHomeOf } from '../../shared/bots/chats/bot-home-of'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { writePluginFileAtomically } from '../plugins/installation/plugin-atomic-file-write'
import { getDataFile } from '../persistence/loading-store/user-data-path'

const HomeSchema = lazyZodSchema(() =>
  z.union([z.literal('owner'), z.object({ accountId: z.string().min(1).max(200) })])
)
// An entry this build can't read is dropped alone, never the whole file.
const FileSchema = lazyZodSchema(() =>
  z.object({ homes: z.record(z.string(), HomeSchema.optional().catch(undefined)) })
)

export class ComposioSetupHomes {
  private homes: Record<string, BotHomeOf> = {}
  private loading: Promise<void> | null = null
  private writing: Promise<void> = Promise.resolve()

  constructor(
    private readonly path: () => string = () =>
      join(dirname(getDataFile()), 'orca-composio-setup-homes.json')
  ) {}

  /** Reads the file once; every read and write after it sees what it held. */
  load(): Promise<void> {
    this.loading ??= readFile(this.path(), 'utf-8').then(
      (text) => {
        const parsed = FileSchema.safeParse(safeJson(text)).data?.homes ?? {}
        const read = Object.fromEntries(
          Object.entries(parsed).flatMap(([botId, home]) => (home ? [[botId, home]] : []))
        )
        // A home set while the file was read is newer.
        this.homes = { ...read, ...this.homes }
      },
      () => undefined
    )
    return this.loading
  }

  /** Null when no one has started this bot's setup since this was kept, or before `load`. */
  get(botId: string): BotHomeOf | null {
    return this.homes[botId] ?? null
  }

  async set(botId: string, home: BotHomeOf): Promise<void> {
    await this.load()
    const current = this.homes[botId]
    if (current && JSON.stringify(current) === JSON.stringify(home)) {
      return
    }
    await this.write({ ...this.homes, [botId]: home })
  }

  /** Drops a deleted bot's entry. */
  async forget(botId: string): Promise<void> {
    await this.load()
    if (botId in this.homes) {
      const { [botId]: _gone, ...rest } = this.homes
      await this.write(rest)
    }
  }

  private write(homes: Record<string, BotHomeOf>): Promise<void> {
    this.homes = homes
    const text = `${JSON.stringify({ homes })}\n`
    this.writing = this.writing
      .catch(() => undefined)
      .then(async () => {
        await mkdir(dirname(this.path()), { recursive: true })
        await writePluginFileAtomically(this.path(), text)
      })
    return this.writing
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

let installed: ComposioSetupHomes | null = null

export function composioSetupHomes(): ComposioSetupHomes {
  installed ??= new ComposioSetupHomes()
  return installed
}
