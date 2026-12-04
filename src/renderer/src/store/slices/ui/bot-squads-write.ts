// Squads and squad folds are written whole, so a stale sync broadcast must not overwrite an in-flight local write.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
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
export function writeBotSquadsAndFolds(
  botSquads: BotSquad[],
  botSquadFolds: SquadFolds
): Promise<boolean> {
  pendingSquadWrites += 1
  pendingSquadFoldWrites += 1
  // A synchronous throw must not leave hydration held indefinitely.
  return new Promise<unknown>((resolve) => resolve(window.api.ui.set({ botSquads, botSquadFolds })))
    .then(() => true)
    .catch((error: unknown) => {
      console.error(error)
      toast.error(translate('bots.squads.saveFailed', 'Could not save squad changes. Try again.'))
      return false
    })
    .finally(() => {
      pendingSquadWrites -= 1
      pendingSquadFoldWrites -= 1
    })
}

/** Persists squad folds; until settled, sync hydration keeps this window's local fold map. */
export function writeBotSquadFolds(botSquadFolds: SquadFolds): Promise<boolean> {
  pendingSquadFoldWrites += 1
  return new Promise<unknown>((resolve) => resolve(window.api.ui.set({ botSquadFolds })))
    .then(() => true)
    .catch((error: unknown) => {
      console.error(error)
      toast.error(
        translate('bots.squads.saveFoldFailed', 'Could not save squad collapse state. Try again.')
      )
      return false
    })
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
