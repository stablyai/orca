import type { Bot } from '#shared/bot-types'
import { markImmutableBotSnapshot } from '#shared/bots/core/bot-lookup-index'
import { splitBotsByOlderBuildSupport } from '#shared/bots/sharing/bot-older-build-support'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'

type SavedBotLists = Pick<
  PersistedState,
  'bots' | 'botsNewerAgents' | 'botsOverLimits' | 'botOrder' | 'botsPermissionDefaultMigrated'
>

/** The loaded bots in the lists they are saved in, asking for a save when the profile has them elsewhere. */
export function splitLoadedBots(
  parsed: PersistedState,
  loaded: Bot[] | undefined,
  savedOrder: string[] | undefined,
  markNeedsSave: () => void
): SavedBotLists {
  const { readable, newer, overLimits } = splitBotsByOlderBuildSupport(loaded ?? [])
  const keptApart = newer.length + overLimits.length > 0
  const hasStaleLists =
    parsed.botsNewerAgents !== undefined ||
    parsed.botsOverLimits !== undefined ||
    parsed.botOrder !== undefined
  const misfiled =
    parsed.bots?.length !== readable.length ||
    (parsed.botsOverLimits?.length ?? 0) !== overLimits.length
  if (keptApart ? misfiled : hasStaleLists) {
    markNeedsSave()
  }
  if (!loaded) {
    return {}
  }
  return {
    bots: markImmutableBotSnapshot(readable),
    botsPermissionDefaultMigrated: true,
    ...(newer.length > 0 ? { botsNewerAgents: markImmutableBotSnapshot(newer) } : {}),
    ...(overLimits.length > 0 ? { botsOverLimits: markImmutableBotSnapshot(overLimits) } : {}),
    ...(keptApart
      ? { botOrder: markImmutableBotSnapshot(savedOrder ?? loaded.map((bot) => bot.id)) }
      : {})
  }
}
