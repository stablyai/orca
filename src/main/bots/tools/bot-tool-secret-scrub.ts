// Copies of a tool's saved values an older Orca mirrored into the owner's Claude config, for signing
// tools in; a relayed tool never signs in, so its mirror entry only holds a secret.
import { existsSync } from 'node:fs'
import { dropClaudeMirrorServers } from './bot-tools-claude'
import { readBotToolServers } from './bot-tools-file'
import type { BotToolsCli } from './bot-tools-host'

const carriesValues = (entry: unknown): boolean =>
  typeof entry === 'object' &&
  entry !== null &&
  'headers' in entry &&
  typeof entry.headers === 'object' &&
  entry.headers !== null &&
  Object.keys(entry.headers).length > 0

/** Removes the bot's mirrored servers that hold header values; throws when it can't. */
async function scrubClaudeToolMirror(cli: BotToolsCli): Promise<void> {
  if (cli.agent !== 'claude' || !existsSync(cli.signInFolder)) {
    return
  }
  const relayed = new Set(
    (await readBotToolServers(cli.folder))
      .filter((server) => 'url' in server && server.credential)
      .map((server) => server.name)
  )
  const dropped = await dropClaudeMirrorServers(
    cli,
    (name, entry) => relayed.has(name) || carriesValues(entry)
  )
  if (!dropped) {
    throw new Error("Orca couldn't remove a tool's saved values from Claude Code's config.")
  }
}

/** Cleanups per bot and Claude account: each account keeps its own copy, so another account's
 *  cleanup says nothing about this one. A failed cleanup runs again on the next call. */
export class ClaudeMirrorScrubs {
  private readonly running = new Map<string, Promise<void>>()
  private readonly clean = new Set<string>()

  constructor(
    private readonly scrub: (cli: BotToolsCli) => Promise<void> = scrubClaudeToolMirror
  ) {}

  async ensure(cli: BotToolsCli): Promise<void> {
    const key = `${cli.botId}\0${cli.accountHome ?? ''}`
    if (this.clean.has(key)) {
      return
    }
    let work = this.running.get(key)
    if (!work) {
      work = this.scrub(cli)
        .then(() => {
          this.clean.add(key)
        })
        .finally(() => this.running.delete(key))
      this.running.set(key, work)
    }
    await work
  }
}
