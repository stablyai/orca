// What a team bot's SOUL.md holds, as its team's audit log last knew it. Whatever wrote the file, one look at
// a time compares it with that. Somebody is named only if their one save explains the whole difference.
// Nothing is kept on the disk: a change made while Orca is closed is not seen.
import { join } from 'node:path'
import type { BotAuditCall } from '../team-audit/team-bot-changes'
import type { BotHomeFilesystem } from '../workspaces/bot-home'

export type BotSoulAuthor =
  /** Whoever's call saved the file, or said yes to a request. */
  | { kind: 'editor' | 'wish' }
  /** The bot, whose turn edited the file; `turnItemId` only while no other chat of its ran. */
  | { kind: 'chat'; sessionId: string; turnItemId?: string | undefined }

/** A save that ended; `text` is absent where only its author is known. */
type Save = { by: BotSoulAuthor; audit: BotAuditCall; text?: { before: string; after: string } }

/** Without `by`: nobody knows who. Exported for the team's audit log, which comes next. */
export type BotSoulChange = { botId: string; before: string; after: string } & Pick<Save, 'audit'> &
  Partial<Pick<Save, 'by'>>

/** What no save's text explains is looked at again after this: one still under way is known by then. */
export const SOUL_SETTLES_MS = 1_000

export class BotSoulRecord {
  /** For one time a bot is shared: what changed before that, or in between, is no team's. */
  private readonly known = new Map<string, { team: string; text: string }>()
  private readonly saves = new Map<string, Save[]>()
  private readonly looks = new Map<string, Promise<void>>()
  onChanged: (change: BotSoulChange) => void = () => {}

  constructor(
    private readonly fs: Pick<BotHomeFilesystem, 'readText' | 'fileMissing'>,
    /** Whose call this is, for a bot whose team hears of it; any other bot is never looked at. */
    private readonly auditOf: (botId: string, atTheWindow?: boolean) => BotAuditCall | undefined
  ) {}

  /** Whether any of this is done for the bot: not for a private one, nor while it is off. */
  hears(botId: string): boolean {
    return this.auditOf(botId) !== undefined
  }

  wrote(botId: string, folder: string, by: BotSoulAuthor, text?: Save['text']): void {
    const audit = this.auditOf(botId, by.kind === 'editor')
    if (audit) {
      const save = { by, audit, ...(text ? { text } : {}) }
      this.saves.set(botId, [...(this.saves.get(botId) ?? []), save])
    }
    this.look(botId, folder)
  }

  /** Behind the looks before it; nothing waits for it. */
  look(botId: string, folder: string): void {
    const path = join(folder, 'SOUL.md')
    const look = (this.looks.get(botId) ?? Promise.resolve())
      .then(() => this.compare(botId, path, []))
      .catch((error: unknown) => console.warn('[bots] could not look at a bot’s soul', error))
    this.looks.set(botId, look)
  }

  removed(botId: string): void {
    this.known.delete(botId)
    this.saves.delete(botId)
    this.looks.delete(botId)
  }

  private async compare(botId: string, path: string, earlier: Save[], last = false): Promise<void> {
    const audit = this.auditOf(botId)
    if (!audit) {
      this.removed(botId)
      return
    }
    // Before the read, which then shows what they wrote.
    const saves = [...earlier, ...(this.saves.get(botId) ?? [])].filter(
      (save) => save.audit.team === audit.team
    )
    this.saves.delete(botId)
    const after =
      (await this.fs.readText(path)) ?? ((await this.fs.fileMissing(path)) ? '' : undefined)
    if (after === undefined || this.auditOf(botId)?.team !== audit.team) {
      return
    }
    const known = this.known.get(botId)
    const before =
      known?.team === audit.team
        ? known.text
        : (saves.find(({ text }) => text)?.text?.before ?? after)
    const save = saves.find(({ text }) =>
      text ? text.before === before && text.after === after : saves.length === 1
    )
    if (before !== after && !save?.text && !last) {
      await new Promise((resolve) => setTimeout(resolve, SOUL_SETTLES_MS).unref())
      return this.compare(botId, path, saves, true)
    }
    this.known.set(botId, { team: audit.team, text: after })
    if (before !== after) {
      this.onChanged({ botId, before, after, audit, ...save })
    }
  }
}
