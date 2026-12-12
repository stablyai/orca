import type { BotGroup } from '../../shared/bots/bot-group'
import { resolveEnvironment } from '../../shared/remote-runtime/host-store/runtime-environment-store'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import {
  RuntimeClientError,
  RuntimeRpcFailureError,
  type RuntimeCallOptions
} from '../runtime/connection/types'
import {
  formatBotGroupList,
  projectBotGroup,
  type BotGroupHostRef,
  type BotGroupListResult,
  type BotGroupMemberLookup
} from './bot-groups-format'
import { readBotGroupsAcrossServers, type BotGroupsFleetDependencies } from './bot-groups-fleet'

export type BotGroupsRpcMethodMap = {
  'bots.groups.list': { groups: BotGroup[] }
  'bots.list': { bots: readonly BotGroupMemberLookup[] }
  'status.get': Pick<RuntimeStatus, 'runtimeId' | 'machineName'>
}

export type BotGroupsRpcClient = Pick<
  HandlerContext['client'],
  'isRemote' | 'environmentSelector' | 'userDataPath'
> & {
  call<M extends keyof BotGroupsRpcMethodMap>(
    method: M,
    params?: undefined,
    options?: RuntimeCallOptions
  ): Promise<RuntimeRpcSuccess<BotGroupsRpcMethodMap[M]>>
}

export type BotGroupHostTarget =
  | { kind: 'local' }
  | { kind: 'environment'; environment: string; environmentId?: string }
  | { kind: 'pairing-code' }

export const BOT_GROUPS_UNSUPPORTED_MESSAGE =
  'This Orca host does not support listing bot groups. Update Orca on that host and try again.'

function callNoParams<M extends keyof BotGroupsRpcMethodMap>(
  client: BotGroupsRpcClient,
  method: M,
  options?: RuntimeCallOptions
): Promise<RuntimeRpcSuccess<BotGroupsRpcMethodMap[M]>> {
  return options ? client.call(method, undefined, options) : client.call(method)
}

export function isBotGroupsMethodNotFoundError(error: unknown): boolean {
  return error instanceof RuntimeRpcFailureError && error.code === 'method_not_found'
}

async function resolveTargetHost(client: BotGroupsRpcClient): Promise<BotGroupHostTarget> {
  if (!client.isRemote) {
    return { kind: 'local' }
  }
  if (!client.environmentSelector) {
    return { kind: 'pairing-code' }
  }
  const resolved = await resolveEnvironment(client.userDataPath, client.environmentSelector).catch(
    () => null
  )
  return resolved
    ? { kind: 'environment', environment: resolved.name, environmentId: resolved.id }
    : { kind: 'environment', environment: client.environmentSelector }
}

export async function readHostBotGroups(
  client: BotGroupsRpcClient,
  target?: BotGroupHostTarget,
  options?: RuntimeCallOptions
): Promise<RuntimeRpcSuccess<BotGroupListResult>> {
  let groupsResponse: RuntimeRpcSuccess<{ groups: BotGroup[] }>
  try {
    groupsResponse = await callNoParams(client, 'bots.groups.list', options)
  } catch (error) {
    if (isBotGroupsMethodNotFoundError(error)) {
      throw new RuntimeClientError('incompatible_runtime', BOT_GROUPS_UNSUPPORTED_MESSAGE)
    }
    throw error
  }

  const hostTarget = target ?? (await resolveTargetHost(client))
  const rawGroups = groupsResponse.result.groups
  const [botsResponse, statusResponse] = await Promise.all([
    rawGroups.length > 0 ? callNoParams(client, 'bots.list', options) : Promise.resolve(null),
    callNoParams(client, 'status.get', options).catch(() => null)
  ])

  const runtimeId = groupsResponse._meta.runtimeId
  const machineName =
    statusResponse?._meta.runtimeId === runtimeId
      ? statusResponse.result.machineName?.trim()
      : undefined
  const host: BotGroupHostRef = {
    kind: hostTarget.kind,
    ...(hostTarget.kind === 'environment' ? { environment: hostTarget.environment } : {}),
    ...(hostTarget.kind === 'environment' && hostTarget.environmentId
      ? { environmentId: hostTarget.environmentId }
      : {}),
    ...(machineName ? { machineName } : {}),
    runtimeId
  }

  const bots = botsResponse?._meta.runtimeId === runtimeId ? botsResponse.result.bots : []
  const botsById = new Map<string, BotGroupMemberLookup>(bots.map((bot) => [bot.id, bot]))
  const groups = rawGroups.map((group) => projectBotGroup(group, host, botsById))

  return {
    id: groupsResponse.id,
    ok: true,
    result: {
      hosts: [{ ...host, status: 'ok', groupCount: groups.length }],
      groups,
      unreachable: []
    },
    _meta: groupsResponse._meta
  }
}

export function shouldAggregateBotGroups(
  flags: ReadonlyMap<string, string | boolean>,
  client: Pick<BotGroupsRpcClient, 'isRemote'>
): boolean {
  return !flags.has('environment') && !flags.has('pairing-code') && !client.isRemote
}

export async function listBotGroups(
  ctx: {
    flags: ReadonlyMap<string, string | boolean>
    client: BotGroupsRpcClient
  },
  fleetDependencies?: BotGroupsFleetDependencies
): Promise<RuntimeRpcSuccess<BotGroupListResult>> {
  if (shouldAggregateBotGroups(ctx.flags, ctx.client)) {
    return readBotGroupsAcrossServers(ctx.client, readHostBotGroups, fleetDependencies)
  }
  return readHostBotGroups(ctx.client)
}

export const BOT_GROUP_HANDLERS: Record<string, CommandHandler> = {
  'bot group list': async ({ flags, client, json }) => {
    const response = await listBotGroups({ flags, client })
    printResult(response, json, formatBotGroupList)
  }
}
