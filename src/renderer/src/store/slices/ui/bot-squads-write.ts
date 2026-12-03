// Squads and squad folds are written whole, so a stale sync broadcast must not overwrite an in-flight local write.
import {
  normalizeBotSquadFolds,
  normalizeBotSquads,
  type BotSquad,
  type BotSquadFold
} from '../../../../../shared/bots/bot-squads'

type SquadFolds = Record<string, BotSquadFold>
type HydrationSource = 'startup' | 'startup-fallback' | 'sync'

let pendingSquadWrites = 0
let pendingSquadFoldWrites = 0

/** Persists squads + pruned folds; until settled, sync hydration keeps this window's local values. */
export function writeBotSquadsAndFolds(botSquads: BotSquad[], botSquadFolds: SquadFolds): void {
  pendingSquadWrites += 1
  pendingSquadFoldWrites += 1
  // A synchronous throw must not leave hydration held indefinitely.
  new Promise<unknown>((resolve) => resolve(window.api.ui.set({ botSquads, botSquadFolds })))
    .catch(console.error)
    .finally(() => {
      pendingSquadWrites -= 1
      pendingSquadFoldWrites -= 1
    })
}

/** Persists squad folds; until settled, sync hydration keeps this window's local fold map. */
export function writeBotSquadFolds(botSquadFolds: SquadFolds): void {
  pendingSquadFoldWrites += 1
  new Promise<unknown>((resolve) => resolve(window.api.ui.set({ botSquadFolds })))
    .catch(console.error)
    .finally(() => {
      pendingSquadFoldWrites -= 1
    })
}

export function hydrateBotSquads(
  persisted: unknown,
  local: BotSquad[],
  source?: HydrationSource
): BotSquad[] {
  return source === 'sync' && pendingSquadWrites > 0 ? local : normalizeBotSquads(persisted)
}

export function hydrateBotSquadFolds(
  persisted: unknown,
  local: SquadFolds,
  source?: HydrationSource
): SquadFolds {
  return source === 'sync' && pendingSquadFoldWrites > 0 ? local : normalizeBotSquadFolds(persisted)
}
