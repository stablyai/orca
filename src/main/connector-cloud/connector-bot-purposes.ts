// What each shared bot is for, as `bot list` and the @ picker read it (SOUL.md's first paragraph), kept
// for the hello, which is said without reading files: the cloud shows it to the people it is shared with.
import { teamSharingOn } from '../bots/team-share/team-sharing-switch'
import { join } from 'node:path'
import { CONNECTOR_LIMITS } from '../../../cloud/packages/connector-contract/src/connector-limits'
import type { Bot } from '#shared/bot-types'
import { soulSpecialty } from '#shared/bot-roster'
import { soulDescription } from '#shared/bot-soul'
import { botInvitedShares } from '#shared/bots/sharing/bot-view-only-shares'
import { viewOnlyText } from '#shared/bots/sharing/bot-view-only-text'
import { SerialRerun } from '#shared/concurrency/serial-rerun'
import { botHomeFolder, localBotHomeFilesystem } from '../bots/workspaces/bot-home'

type ConnectorBotPurposesDeps = {
  bots: () => readonly Pick<Bot, 'id' | 'folder' | 'shares' | 'viewOnlyShares'>[]
  /** SOUL.md's text, or null when it can't be read. */
  readSoul?: (bot: Pick<Bot, 'folder'>) => Promise<string | null>
}

const readSoul = (bot: Pick<Bot, 'folder'>): Promise<string | null> =>
  localBotHomeFilesystem.readText(join(botHomeFolder(bot), 'SOUL.md'))

/** SOUL.md's text, or null when it can't be read. */
export const readBotSoul = (bot: Pick<Bot, 'folder'>): Promise<string | null> =>
  readSoul(bot).catch(() => null)

/** What a bot is for, as the people it is shared with read it: absent when empty, cut to the contract's
 *  cap. Cleaned first when a view-only person reads it, before `soulSpecialty` makes its own cut. */
export function sharedBotPurpose(soul: string | null, viewOnly: boolean): string | undefined {
  const shown = viewOnly && soul ? viewOnlyText(soulDescription(soul) ?? '') : soul
  const purpose = soulSpecialty(shown)
  const max = CONNECTOR_LIMITS.maxBotPurposeLength
  if (!purpose || purpose.length <= max) {
    return purpose ?? undefined
  }
  // The contract counts UTF-16 units; never end on half a pair.
  const cut = purpose.slice(0, max)
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut
}

type KeptPurpose = { text: string; viewOnly: boolean }

const hasViewOnly = (bot: Pick<Bot, 'viewOnlyShares'>): boolean =>
  Boolean(bot.viewOnlyShares?.length)

export class ConnectorBotPurposes {
  private kept = new Map<string, KeptPurpose>()
  private readonly reads = new SerialRerun(() => this.read())
  private readonly listeners = new Set<() => void>()

  constructor(private readonly deps: ConnectorBotPurposesDeps) {}

  /** None while a bot's first view-only share still waits for its read: the one kept is not cleaned. */
  of(bot: Pick<Bot, 'id' | 'viewOnlyShares'>): string | undefined {
    const kept = this.kept.get(bot.id)
    return kept && (kept.viewOnly || !hasViewOnly(bot)) ? kept.text : undefined
  }

  /** Called when a read keeps other purposes than before: the hello says them again. */
  onChange(listener: () => void): void {
    this.listeners.add(listener)
  }

  /** Reads them again; settles once the latest read is kept. */
  refresh(): Promise<void> {
    return this.reads.start()
  }

  private async read(): Promise<void> {
    // Only a shared bot's, while sharing is on: nobody else is shown it, and each read is a file.
    const shared = teamSharingOn()
      ? this.deps.bots().filter((bot) => botInvitedShares(bot).length > 0)
      : []
    const read = this.deps.readSoul ?? readSoul
    const next = new Map<string, KeptPurpose>()
    for (const bot of shared) {
      const viewOnly = hasViewOnly(bot)
      const text = sharedBotPurpose(await read(bot).catch(() => null), viewOnly)
      if (text) {
        next.set(bot.id, { text, viewOnly })
      }
    }
    const before = JSON.stringify([...this.kept])
    this.kept = next
    if (JSON.stringify([...next]) !== before) {
      for (const listener of this.listeners) {
        listener()
      }
    }
  }
}
