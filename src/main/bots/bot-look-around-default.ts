// Look around's host-wide default, applied to the bots whose owner never chose on or off.
import type { Bot } from '../../shared/bot-types'
import {
  isImmutableBotSnapshot,
  markImmutableBotSnapshot
} from '../../shared/bots/bot-lookup-index'
import {
  hostLookAroundDefault,
  resolveLookAround,
  type LookAroundDefault
} from '../../shared/bots/look-around/bot-look-around'
import { applyBotUpdates, type BotHostUpdates } from '../../shared/rpc-contract/bots-params'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

/** Bots with the look-around setting that applies now, for readers only: a save starts from the store's
 *  record. The same record and default give the same object, so lists read often stay cheap. */
export class BotLookAroundResolver {
  private byDefault: LookAroundDefault = { on: true }
  private resolved = new WeakMap<Bot, Bot>()
  private listed: { from: readonly Bot[]; bots: Bot[] } | null = null

  constructor(private readonly settings: () => Parameters<typeof hostLookAroundDefault>[0]) {}

  current(): LookAroundDefault {
    const next = hostLookAroundDefault(this.settings())
    if (next.on !== this.byDefault.on || next.since !== this.byDefault.since) {
      this.byDefault = next
      this.resolved = new WeakMap()
      this.listed = null
    }
    return this.byDefault
  }

  one(bot: Bot): Bot {
    const byDefault = this.current()
    const known = this.resolved.get(bot)
    if (known) {
      return known
    }
    const next = { ...bot, lookAround: resolveLookAround(bot.lookAround, byDefault) }
    this.resolved.set(bot, next)
    return next
  }

  /** The saved record after an edit; turning Look around on is judged against what applied before. */
  updated(bot: Bot, updates: BotHostUpdates): Bot {
    return { ...applyBotUpdates(bot, updates, this.current()), updatedAt: Date.now() }
  }

  all(bots: Bot[]): Bot[] {
    this.current()
    // The store hands back the same array until a bot changes.
    if (this.listed?.from !== bots) {
      const listed = bots.map((bot) => this.one(bot))
      // Keeps bot lookups by id and home constant-time, as on the store's own array.
      this.listed = {
        from: bots,
        bots: isImmutableBotSnapshot(bots) ? markImmutableBotSnapshot(listed) : listed
      }
    }
    return this.listed.bots
  }
}

/** Windows and phones re-read their bots, Up next and settings when the default changes. */
export function followLookAroundDefault(
  runtime: Pick<OrcaRuntimeService, 'notifyBotsChanged'>,
  onSettingsChanged: RuntimeStore['onSettingsChanged']
): void {
  onSettingsChanged?.((updates) => {
    if ('botLookAroundDefault' in updates) {
      runtime.notifyBotsChanged({ kinds: ['bot', 'lookAround', 'settings'] })
    }
  })
}
