// Whose Home each bot's Composio setup is in, kept across restarts so its later cards and turns
// (a sign-in that finishes, an expired one) land in the chat of whoever started it. A file of its
// own: builds before it never read it, and one it can't read holds nothing.
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import type { BotHomeOf } from '../../shared/bots/bot-home-of'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { writeFileAtomically } from '../filesystem/atomic-file-publication'
import { getDataFile } from '../persistence/loading-store/user-data-path'

const HomeSchema = lazyZodSchema(() =>
  z.union([z.literal('owner'), z.object({ accountId: z.string().min(1).max(200) })])
)
// An entry this build can't read is dropped alone, never the whole file.
const FileSchema = lazyZodSchema(() =>
  z.object({ homes: z.record(z.string(), HomeSchema.optional().catch(undefined)) })
)

export class ComposioSetupHomes {
  private homes: Record<string, BotHomeOf> | null = null

  constructor(
    private readonly path: () => string = () =>
      join(dirname(getDataFile()), 'orca-composio-setup-homes.json')
  ) {}

  /** Null when no one has started this bot's setup since this was kept. */
  get(botId: string): BotHomeOf | null {
    return this.all()[botId] ?? null
  }

  set(botId: string, home: BotHomeOf): void {
    const current = this.all()[botId]
    if (current && JSON.stringify(current) === JSON.stringify(home)) {
      return
    }
    this.write({ ...this.all(), [botId]: home })
  }

  /** Drops a deleted bot's entry. */
  forget(botId: string): void {
    if (botId in this.all()) {
      const { [botId]: _gone, ...rest } = this.all()
      this.write(rest)
    }
  }

  private all(): Record<string, BotHomeOf> {
    if (!this.homes) {
      try {
        const parsed = FileSchema.parse(JSON.parse(readFileSync(this.path(), 'utf-8'))).homes
        this.homes = Object.fromEntries(
          Object.entries(parsed).flatMap(([botId, home]) => (home ? [[botId, home]] : []))
        )
      } catch {
        this.homes = {}
      }
    }
    return this.homes
  }

  private write(homes: Record<string, BotHomeOf>): void {
    mkdirSync(dirname(this.path()), { recursive: true })
    writeFileAtomically(this.path(), `${JSON.stringify({ homes })}\n`)
    this.homes = homes
  }
}

let installed: ComposioSetupHomes | null = null

export function composioSetupHomes(): ComposioSetupHomes {
  installed ??= new ComposioSetupHomes()
  return installed
}
