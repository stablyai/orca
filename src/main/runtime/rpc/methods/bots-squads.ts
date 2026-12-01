import { randomUUID } from 'node:crypto'
import {
  assignBotToSquad,
  createBotSquad,
  deleteBotSquad,
  normalizeBotSquadFolds,
  normalizeBotSquadName,
  normalizeBotSquads,
  pruneBotSquadFolds,
  renameBotSquad,
  type BotSquad
} from '../../../../shared/bots/bot-squads'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  BotSquadAssignParams,
  BotSquadCreateParams,
  BotSquadDeleteParams,
  BotSquadRenameParams
} from '../../../../shared/rpc-contract/bots-squads-params'
import { defineMethod, InvalidArgumentError } from '../core'

function findSquadBySelector(squads: readonly BotSquad[], selector: string): BotSquad | null {
  const key = selector.trim().toLowerCase()
  return (
    squads.find((squad) => squad.id === selector) ??
    squads.find((squad) => squad.name.toLowerCase() === key) ??
    null
  )
}

function resolveBotKey(rawKey: string): string {
  return rawKey.includes('/') ? rawKey : `${LOCAL_EXECUTION_HOST_ID}/${rawKey}`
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
      const id = `squad-${randomUUID().slice(0, 8)}`
      const memberKeys = (params.memberKeys ?? []).map(resolveBotKey)
      const squads = createBotSquad(existing, {
        id,
        name,
        memberKeys,
        groupKey: params.groupKey
      })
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
      const squads = renameBotSquad(existing, target.id, name)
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
      const squads = deleteBotSquad(existing, target.id)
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
      const squads = assignBotToSquad(existing, resolveBotKey(params.botKey), target?.id ?? null)
      runtime.updateUIState({ botSquads: squads })
      return { squads }
    }
  })
] as const
