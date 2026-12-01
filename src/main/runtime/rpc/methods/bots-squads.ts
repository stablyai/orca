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

function findSquadBySelector(squads: readonly BotSquad[], selector: string): BotSquad | null {
  const trimmed = selector.trim()
  const key = trimmed.toLowerCase()
  return (
    squads.find((squad) => squad.id === trimmed) ??
    squads.find((squad) => squad.name.toLowerCase() === key) ??
    null
  )
}

function resolveBotKey(rawKey: string): string {
  const trimmed = rawKey.trim()
  return trimmed.includes('/') ? trimmed : `${LOCAL_EXECUTION_HOST_ID}/${trimmed}`
}

export const BOT_SQUAD_METHODS = [
  defineMethod({
    name: 'bots.squads.list',
    permission: 'workspace',
    params: null,
    handler: (_params, { runtime }) => ({
      squads: normalizeBotSquads(runtime.getUIState().botSquads)
    })
  }),
  defineMethod({
    name: 'bots.squads.create',
    permission: 'workspace',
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
    params: BotSquadRenameParams,
    handler: (params, { runtime }) => {
      const name = normalizeBotSquadName(params.name)
      if (!name) {
        throw new InvalidArgumentError('Invalid squad name')
      }
      const existing = normalizeBotSquads(runtime.getUIState().botSquads)
      const target = findSquadBySelector(existing, params.squad)
      if (!target) {
        throw new InvalidArgumentError(`No squad named ${params.squad}`)
      }
      const squads = normalizeBotSquads(renameBotSquad(existing, target.id, name))
      runtime.updateUIState({ botSquads: squads })
      return { squad: squads.find((squad) => squad.id === target.id)!, squads }
    }
  }),
  defineMethod({
    name: 'bots.squads.delete',
    permission: 'workspace',
    params: BotSquadDeleteParams,
    handler: (params, { runtime }) => {
      const ui = runtime.getUIState()
      const existing = normalizeBotSquads(ui.botSquads)
      const target = findSquadBySelector(existing, params.squad)
      if (!target) {
        throw new InvalidArgumentError(`No squad named ${params.squad}`)
      }
      const squads = normalizeBotSquads(deleteBotSquad(existing, target.id))
      const botSquadFolds = pruneBotSquadFolds(normalizeBotSquadFolds(ui.botSquadFolds), squads)
      runtime.updateUIState({ botSquads: squads, botSquadFolds })
      return { deleted: target.id, squads }
    }
  }),
  defineMethod({
    name: 'bots.squads.assign',
    permission: 'workspace',
    params: BotSquadAssignParams,
    handler: (params, { runtime }) => {
      const existing = normalizeBotSquads(runtime.getUIState().botSquads)
      const target = params.squad === null ? null : findSquadBySelector(existing, params.squad)
      if (params.squad !== null && !target) {
        throw new InvalidArgumentError(`No squad named ${params.squad}`)
      }
      const botKey = resolveBotKey(params.botKey)
      if (
        target !== null &&
        !target.memberKeys.includes(botKey) &&
        target.memberKeys.length >= BOT_SQUAD_MAX_MEMBERS
      ) {
        throw new InvalidArgumentError(
          `Squad "${target.name}" already has the maximum of ${BOT_SQUAD_MAX_MEMBERS} members`
        )
      }
      const squads = normalizeBotSquads(assignBotToSquad(existing, botKey, target?.id ?? null))
      runtime.updateUIState({ botSquads: squads })
      const resolvedSquad = target ? (squads.find((squad) => squad.id === target.id) ?? null) : null
      return { squad: resolvedSquad, squads }
    }
  })
] as const
