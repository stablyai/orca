import { randomUUID } from 'node:crypto'
import {
  assignBotToSquad,
  BOT_SQUAD_MAX_COUNT,
  BOT_SQUAD_MAX_MEMBERS,
  createBotSquad,
  deleteBotSquad,
  normalizeBotSquadFolds,
  normalizeBotSquadName,
  normalizeBotSquads,
  pruneBotSquadFolds,
  renameBotSquad,
  squadForBotKey,
  type BotSquad
} from '../../../../shared/bots/bot-squads'
import {
  formatBotSquadSelectorError,
  resolveBotSquadSelector,
  tryAssignBotToSquad
} from '../../../../shared/bots/bot-squad-selector'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  BotSquadAssignParams,
  BotSquadCreateParams,
  BotSquadDeleteParams,
  BotSquadRenameParams
} from '../../../../shared/rpc-contract/bots-squads-params'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../core'

/** Safely reads normalized squads from a runtime whose UI store may be unavailable. */
export function readRuntimeBotSquads(runtime: RpcContext['runtime']): BotSquad[] {
  try {
    return normalizeBotSquads(runtime.getUIState().botSquads)
  } catch {
    return []
  }
}

/** Removes a deleted bot's key from any Squad so stale keys do not consume member capacity. */
export function removeDeletedBotFromSquads(runtime: RpcContext['runtime'], botId: string): void {
  const existing = readRuntimeBotSquads(runtime)
  const deletedKey = `${LOCAL_EXECUTION_HOST_ID}/${botId}`
  if (!squadForBotKey(existing, deletedKey)) {
    return
  }
  runtime.updateUIState({
    botSquads: normalizeBotSquads(assignBotToSquad(existing, deletedKey, null))
  })
}

export type CreatedBotSquadOutcome =
  | { status: 'assigned' }
  | { status: 'squad_not_found' | 'ui_unavailable'; warning: string }
  | { status: 'squad_full'; squadName: string; warning: string }

/** Assigns a newly created local bot into a Squad and reports explicitly if assignment was skipped. */
export function assignCreatedBotToSquad(
  runtime: RpcContext['runtime'],
  botId: string,
  squadId: string
): CreatedBotSquadOutcome {
  try {
    const existing = normalizeBotSquads(runtime.getUIState().botSquads)
    const botKey = `${LOCAL_EXECUTION_HOST_ID}/${botId}`
    const outcome = tryAssignBotToSquad(existing, botKey, squadId)
    if (outcome.status === 'squad_not_found') {
      return {
        status: 'squad_not_found',
        warning: `Created bot at top level because squad "${squadId}" no longer exists.`
      }
    }
    if (outcome.status === 'squad_full') {
      return {
        status: 'squad_full',
        squadName: outcome.squad.name,
        warning: `Created bot at top level because squad "${outcome.squad.name}" already has the maximum of ${BOT_SQUAD_MAX_MEMBERS} members.`
      }
    }
    runtime.updateUIState({ botSquads: outcome.squads })
    return { status: 'assigned' }
  } catch {
    return {
      status: 'ui_unavailable',
      warning: `Created bot at top level because Squad state is currently unavailable for "${squadId}".`
    }
  }
}

function requireSquadBySelector(squads: readonly BotSquad[], selector: string): BotSquad {
  const resolved = resolveBotSquadSelector(squads, selector)
  if (!resolved.ok) {
    throw new InvalidArgumentError(formatBotSquadSelectorError(selector, resolved))
  }
  return resolved.squad
}

function requireSquadCapacity(squad: BotSquad): void {
  if (squad.memberKeys.length >= BOT_SQUAD_MAX_MEMBERS) {
    throw new InvalidArgumentError(
      `Squad "${squad.name}" already has the maximum of ${BOT_SQUAD_MAX_MEMBERS} members`
    )
  }
}

export function requireBotOfferSquad(runtime: RpcContext['runtime'], selector: string): BotSquad {
  // Let UI-store unavailability propagate instead of masking it as a missing squad.
  if (typeof runtime.getUIState !== 'function') {
    throw new Error('runtime_unavailable')
  }
  const squad = requireSquadBySelector(normalizeBotSquads(runtime.getUIState().botSquads), selector)
  requireSquadCapacity(squad)
  return squad
}

function resolveBotKey(rawKey: string): string {
  const trimmed = rawKey.trim()
  return trimmed.includes('/') ? trimmed : `${LOCAL_EXECUTION_HOST_ID}/${trimmed}`
}

export const BOT_SQUAD_METHODS = [
  defineMethod({
    name: 'bots.squads.list',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: (_params, { runtime }) => ({
      squads: normalizeBotSquads(runtime.getUIState().botSquads)
    })
  }),
  defineMethod({
    name: 'bots.squads.create',
    permission: 'workspace',
    share: 'not-shared',
    params: BotSquadCreateParams,
    handler: (params, { runtime }) => {
      const name = normalizeBotSquadName(params.name)
      if (!name) {
        throw new InvalidArgumentError('Invalid squad name')
      }
      const existing = normalizeBotSquads(runtime.getUIState().botSquads)
      if (existing.length >= BOT_SQUAD_MAX_COUNT) {
        throw new InvalidArgumentError(`Maximum of ${BOT_SQUAD_MAX_COUNT} squads reached`)
      }
      const id = `squad-${randomUUID().slice(0, 8)}`
      const memberKeys = (params.memberKeys ?? []).map(resolveBotKey)
      const squads = normalizeBotSquads(
        createBotSquad(existing, {
          id,
          name,
          memberKeys,
          groupKey: params.groupKey
        })
      )
      runtime.updateUIState({ botSquads: squads })
      return { squad: squads.find((squad) => squad.id === id)!, squads }
    }
  }),
  defineMethod({
    name: 'bots.squads.rename',
    permission: 'workspace',
    share: 'not-shared',
    params: BotSquadRenameParams,
    handler: (params, { runtime }) => {
      const name = normalizeBotSquadName(params.name)
      if (!name) {
        throw new InvalidArgumentError('Invalid squad name')
      }
      const existing = normalizeBotSquads(runtime.getUIState().botSquads)
      const target = requireSquadBySelector(existing, params.squad)
      const squads = normalizeBotSquads(renameBotSquad(existing, target.id, name))
      runtime.updateUIState({ botSquads: squads })
      return { squad: squads.find((squad) => squad.id === target.id)!, squads }
    }
  }),
  defineMethod({
    name: 'bots.squads.delete',
    permission: 'workspace',
    share: 'not-shared',
    params: BotSquadDeleteParams,
    handler: (params, { runtime }) => {
      const ui = runtime.getUIState()
      const existing = normalizeBotSquads(ui.botSquads)
      const target = requireSquadBySelector(existing, params.squad)
      const squads = normalizeBotSquads(deleteBotSquad(existing, target.id))
      const botSquadFolds = pruneBotSquadFolds(normalizeBotSquadFolds(ui.botSquadFolds), squads)
      runtime.updateUIState({ botSquads: squads, botSquadFolds })
      return { deleted: target.id, squads }
    }
  }),
  defineMethod({
    name: 'bots.squads.assign',
    permission: 'workspace',
    share: 'not-shared',
    params: BotSquadAssignParams,
    handler: (params, { runtime }) => {
      const existing = normalizeBotSquads(runtime.getUIState().botSquads)
      const target = params.squad === null ? null : requireSquadBySelector(existing, params.squad)
      const botKey = resolveBotKey(params.botKey)
      if (target !== null && !target.memberKeys.includes(botKey)) {
        requireSquadCapacity(target)
      }
      const squads = normalizeBotSquads(assignBotToSquad(existing, botKey, target?.id ?? null))
      runtime.updateUIState({ botSquads: squads })
      const resolvedSquad = target ? (squads.find((squad) => squad.id === target.id) ?? null) : null
      return { squad: resolvedSquad, squads }
    }
  })
] as const
