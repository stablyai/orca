// A bot link's answers from one paired computer: its own bots, and each server it relays.
import { groupedBy } from '../../../../src/shared/collections/grouped-by'
import { MOBILE_RELAY_PEER_BINDING_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import type {
  BotLinkHostAnswer,
  BotLinkMatch
} from '../../../../src/shared/bots/links/bot-link-resolution'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { BOTS_ITEMS_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import { readHostStatusReply, hostConnectionEpoch } from '../../query/host-status-query'
import { readProbedHostStatus } from '../../transport/connection/host-status-probe-operations'
import type { BotLinkHostAnswers } from './use-bot-link-host-answers'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  relaysToServers,
  scopeRpcClientToExecutionHost
} from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { relayHostsListRead } from '../../worktree/execution-hosts/server-workspace-operations'
import { hostBotsKey, readHostBots, type HostBotsRead } from '../core/host-bots-read'
import { readWhileBotLinkConnected } from './bot-link-connection-read'
import type { SendRequestOptions } from '../../transport/rpc/unvalidated-rpc-request-port'

type BotLinkAnswer = BotLinkHostAnswer['answer'] & { sessionItemLinks?: true }

/** A computer's full read (switch, create, Needs you), as Home lists it. */
export type BotComputerRead = HostBotsRead | Extract<BotLinkAnswer, { kind: 'unreachable' }>

/** One computer a link may open on: `key` is `hostBotsKey` of its paired computer and itself. */
export type BotLinkComputerAnswer<A extends BotLinkAnswer = BotLinkAnswer> = {
  key: string
  pairedHostId: string
  executionHost: ExecutionHostId
  /** A relayed server's name; the paired computer's own name is its profile's. */
  serverLabel?: string
  installationId?: string
  runtimeId?: string
  separateRuntime?: true
  installationEpoch?: string
  peer?: string
  answer: A
}

export type BotComputerAnswer = BotLinkComputerAnswer<BotComputerRead>

/** The paired computer's bots and, through it, each relayed server's; a down server is unreachable. */
export async function readBotLinkComputerAnswers(
  client: RpcClient,
  pairedHostId: string,
  lifetime: { signal?: AbortSignal; timeoutMs?: number } = {}
): Promise<BotLinkComputerAnswer[]> {
  const epoch = hostConnectionEpoch(client)
  try {
    return await readWhileBotLinkConnected(
      client,
      async (signal) => {
        const options: SendRequestOptions = {
          signal,
          timeoutMs: 5000,
          failWhenDisconnected: true,
          budgetSpansConnect: true,
          beforeSend: () => {
            if (signal.aborted || hostConnectionEpoch(client) !== epoch) {
              throw new Error('Bot link discovery superseded')
            }
          }
        }
        const entries = await readBotComputerAnswers(client, pairedHostId, options)
        for (const entry of entries) {
          if (entry.answer.kind !== 'bots') {
            continue
          }
          // A relay's catalog may still name the previous process after a restart.
          entry.runtimeId = entry.answer.listedRuntimeId
          const id = entry.answer.listedInstallationId
          entry.installationId ??= id ?? undefined
          entry.installationEpoch = entry.installationId ? entry.answer.listedEpoch : undefined
          if (id && id !== entry.installationId) {
            entry.answer = { kind: 'unreadable' }
          }
        }
        return entries
      },
      { ...lifetime, timeoutMs: lifetime.timeoutMs ?? 10_000 }
    )
  } catch {
    return [
      {
        key: hostBotsKey(pairedHostId),
        pairedHostId,
        executionHost: LOCAL_EXECUTION_HOST_ID,
        answer: { kind: 'unreachable' }
      }
    ]
  }
}

/** One read of a connected paired computer's bots and its relayed servers'; Home and links share it. */
export async function readBotComputerAnswers(
  client: RpcClient,
  pairedHostId: string,
  /** Absent, each list read joins one already out for the same computer. */
  options?: SendRequestOptions
): Promise<BotComputerAnswer[]> {
  const status = await readHostStatusReply(client, options)
    .then((reply) => readProbedHostStatus(reply)?.status ?? null)
    .catch(() => null)
  options?.beforeSend?.()
  const relays = status !== null && relaysToServers(client, status.capabilities ?? [])
  const [answer, servers] = await Promise.all([
    status?.capabilities
      ? readHostBots(client, hostBotsKey(pairedHostId), options)
      : ({ kind: 'unreadable' } as const),
    relays
      ? relayHostsListRead
          .request(client, undefined, options)
          .then((reply) => relayHostsListRead.interpret(reply))
          .then((read) => (read.accepted ? read.value : null))
          .catch(() => null)
      : null
  ])
  const own: BotComputerAnswer = {
    key: hostBotsKey(pairedHostId),
    pairedHostId,
    executionHost: LOCAL_EXECUTION_HOST_ID,
    ...(status?.hostDescriptor?.installationId
      ? { installationId: status.hostDescriptor.installationId }
      : {}),
    answer
  }
  if (status !== null && !relays) {
    return [own]
  }
  options?.beforeSend?.()
  // Without the computer's status, whether it relays to servers is unknown, as when their list fails.
  if (servers === null) {
    return [
      own,
      {
        key: hostBotsKey(pairedHostId, 'relay-inventory'),
        pairedHostId,
        executionHost: LOCAL_EXECUTION_HOST_ID,
        answer: { kind: 'unreadable' }
      }
    ]
  }
  const bindPeer =
    status?.capabilities?.includes(MOBILE_RELAY_PEER_BINDING_RUNTIME_CAPABILITY) === true
  const scoped = (id: ExecutionHostId) => scopeRpcClientToExecutionHost(client, id)
  // A server's settings open through this computer, so it must pass the server's items on too.
  const relaysItems = status?.capabilities?.includes(BOTS_ITEMS_RUNTIME_CAPABILITY) === true
  const answers = await Promise.all(
    servers.map(async (server): Promise<BotComputerAnswer> => {
      const key = hostBotsKey(pairedHostId, server.hostId)
      const relay = {
        installationId: server.installationId,
        bindPeer: bindPeer && !!options?.signal
      }
      const answer: BotComputerRead =
        server.relay === 'ready'
          ? relayedRead(
              await readHostBots(scoped(server.hostId), key, options, undefined, relay),
              relaysItems
            )
          : server.relay === 'update-needed'
            ? { kind: 'no-capability' }
            : { kind: 'unreachable' }
      const peer = bindPeer && answer.kind === 'bots' && answer.listedPeer
      return {
        key,
        pairedHostId,
        executionHost: server.hostId,
        serverLabel: server.label,
        ...(peer ? { peer } : {}),
        ...(server.installationId ? { installationId: server.installationId } : {}),
        answer
      }
    })
  )
  options?.beforeSend?.()
  return [own, ...answers]
}

/** A relayed server's read as its paired computer passes it on: no items where it can't. */
function relayedRead(read: HostBotsRead, relaysItems: boolean): HostBotsRead {
  if (read.kind !== 'bots' || !read.takesItems || relaysItems) {
    return read
  }
  const { takesItems: _takesItems, ...passed } = read
  return passed
}

// A copied store can have the same installation ID on two running computers.
export function botLinkComputerIndex(entries: BotLinkComputerAnswer[]) {
  const computers = new Map(entries.map((entry) => [entry.key, entry]))
  for (const [id, group] of groupedBy(entries, (entry) => entry.installationId)) {
    if (!id || group.length === 1) {
      continue
    }
    const direct = group.filter((entry) => entry.executionHost === LOCAL_EXECUTION_HOST_ID)
    const runtimes = new Set(group.map((entry) => entry.runtimeId).filter(Boolean))
    if (runtimes.size > 1 || (direct.length > 1 && direct.some((entry) => !entry.runtimeId))) {
      for (const entry of group) {
        computers.set(entry.key, { ...entry, separateRuntime: true })
      }
    }
  }
  return computers
}

export function botLinkRoute(entry: BotLinkComputerAnswer) {
  if (!entry.separateRuntime) {
    return entry.installationId && `installation:${entry.installationId}`
  }
  return JSON.stringify([entry.installationId, entry.runtimeId, entry.runtimeId ? null : entry.key])
}

/** Two inventories can disagree during a handoff. Prefer a route listing this bot, then a direct one. */
export function withoutRelayedTwins<T extends BotLinkComputerAnswer>(
  answers: readonly T[],
  botId?: string
): T[] {
  // A relay passes bots.create on only when its own build takes it.
  const relaysCreate = new Set(
    answers.flatMap((entry) =>
      entry.key === hostBotsKey(entry.pairedHostId) &&
      'takesCreate' in entry.answer &&
      entry.answer.takesCreate === true
        ? [entry.pairedHostId]
        : []
    )
  )
  const rank = (entry: T): number =>
    entry.answer.kind !== 'bots'
      ? 0
      : 'takesCreate' in entry.answer &&
          entry.answer.takesCreate === true &&
          relaysCreate.has(entry.pairedHostId)
        ? 2
        : 1
  const priority = (entry: T) => {
    const direct = entry.executionHost === LOCAL_EXECUTION_HOST_ID
    if (entry.answer.kind !== 'bots') {
      return direct ? 1 : 0
    }
    if (botId && !entry.answer.bots.some((bot) => bot.id === botId)) {
      return direct ? 3 : 2
    }
    return direct ? 6 : 3 + rank(entry)
  }
  const chosen = new Map<string, { entry: T; rank: number }>()
  for (const entry of answers) {
    const id = botLinkRoute(entry)
    if (!id) {
      continue
    }
    const score = priority(entry)
    if (score > (chosen.get(id)?.rank ?? -1)) {
      chosen.set(id, { entry, rank: score })
    }
  }
  return answers.filter((entry) => {
    const id = botLinkRoute(entry)
    return !id || chosen.get(id)?.entry === entry
  })
}

export function liveAlternate(
  computer: BotLinkComputerAnswer,
  { computers, clientFor }: Pick<BotLinkHostAnswers, 'computers' | 'clientFor'>,
  botId?: string
) {
  const route = botLinkRoute(computer)
  if (!route) {
    return
  }
  let fallback: BotLinkComputerAnswer | undefined
  for (const entry of computers.values()) {
    if (
      entry !== computer &&
      botLinkRoute(entry) === route &&
      entry.answer.kind === 'bots' &&
      clientFor(entry.pairedHostId)?.getState() === 'connected'
    ) {
      if (!botId || entry.answer.bots.some((bot) => bot.id === botId)) {
        return entry
      }
      fallback ??= entry
    }
  }
  return fallback
}

export function liveBotMatch(
  match: BotLinkMatch,
  routes: BotLinkHostAnswers,
  redeemed?: { runtimeId?: string } | null
): BotLinkMatch {
  const computer = routes.computers.get(match.hostId)
  if (!computer || routes.clientFor(computer.pairedHostId)?.getState() === 'connected') {
    return match
  }
  const other = liveAlternate(computer, routes, match.bot.id)
  if (
    redeemed &&
    (!other?.runtimeId ||
      other.runtimeId !== (redeemed.runtimeId ?? computer.runtimeId) ||
      (!other.peer && other.executionHost !== LOCAL_EXECUTION_HOST_ID))
  ) {
    return match
  }
  const bot = other?.answer.kind === 'bots' && other.answer.bots.find((b) => b.id === match.bot.id)
  return other && bot ? { hostId: other.key, bot } : match
}
