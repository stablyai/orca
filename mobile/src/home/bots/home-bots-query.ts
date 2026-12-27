import * as z from 'zod'
import type { BotChangeKind } from '../../../../src/shared/bots/core/bot-change-scope'
import type { BotGroup } from '../../../../src/shared/bots/groups/bot-group-schema'
import { isRecord } from '../../../../src/shared/validation/record'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import {
  readBotComputerAnswers,
  type BotComputerAnswer
} from '../../bots/links/bot-link-host-reads'
import { readHostAccessRequests } from '../../bots/access/bot-access-request-operations'
import type { ConnectorAccessRequest } from '../../../../src/shared/connector-bot-access-contract'
import { scopeRpcClientToExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { groupList } from '../../bots/bot-group-operations'
import type { NO_HOST_LIST_INPUT } from '../../host-screen/catalog/host-list-queries'
import { defineHostQuery } from '../../query/host-query'
import { ReadCrossedReconnectError } from '../../query/host-query-errors'
import { hostConnectionEpoch } from '../../query/host-status-query'

// One botsChanged burst reads once.
const HOME_BOTS_REFRESH_FLOOR_MS = 3000
// A stalled relayed server must not pin its group-list slot open indefinitely.
export const HOME_RELAYED_BOT_GROUPS_TIMEOUT_MS = 8_000
// A row's dot and line come from Home's worktree read, so a pane's turn needs no list read.
const LINE_ONLY_KINDS: ReadonlySet<BotChangeKind> = new Set([
  'status',
  'chats',
  'workers',
  'threads'
])

/** A paired computer's own bots and each server's it relays, and each computer's group rooms, read on one connection. */
export type HomeComputerBots = {
  answers: readonly BotComputerAnswer[]
  /** Each computer's rooms by `hostBotsKey`; absent when unknown (not read, or the read failed), so the last ones stand. */
  groupsByKey: Readonly<Record<string, readonly BotGroup[]>>
  /** Each answer's waiting access requests, by its key, as the Bots list counts them; absent unread. */
  accessRequests: Readonly<Record<string, readonly ConnectorAccessRequest[]>>
  /** The connection every answer came over: Needs you counts are live only on that one. */
  epoch: string
  readAt: number
}

function isStoredComputerAnswer(value: unknown): value is BotComputerAnswer {
  if (
    !isRecord(value) ||
    typeof value.key !== 'string' ||
    typeof value.pairedHostId !== 'string' ||
    typeof value.executionHost !== 'string'
  ) {
    return false
  }
  if (!isRecord(value.answer) || typeof value.answer.kind !== 'string') {
    return false
  }
  // A bots answer with no array crashes the row that maps it. Drop the record.
  return value.answer.kind !== 'bots' || Array.isArray(value.answer.bots)
}

/** Live counts must not paint from disk. A row that fails the stored shape is dropped. */
function storedHomeComputerBots(value: HomeComputerBots): HomeComputerBots {
  return {
    answers: value.answers.flatMap((entry) => {
      if (entry.answer.kind !== 'bots') {
        return [entry]
      }
      const { needsYouChangeInMs: _when, ...answer } = entry.answer
      return [{ ...entry, answer: { ...answer, needsYou: {}, waits: {} } }]
    }),
    groupsByKey: value.groupsByKey,
    accessRequests: {},
    // A reload can keep the native connection. The stored epoch would then look live
    // before a new read, and Home would show the stripped list as current.
    epoch: '',
    readAt: value.readAt
  }
}

const storedHomeBotsSchema = z
  .object({
    answers: z.array(z.unknown()),
    groupsByKey: z.record(z.string(), z.array(z.custom<BotGroup>(isRecord))).optional(),
    epoch: z.string(),
    readAt: z.number()
  })
  .transform(
    (value): HomeComputerBots =>
      storedHomeComputerBots({
        answers: value.answers.filter(isStoredComputerAnswer),
        groupsByKey: value.groupsByKey ?? {},
        accessRequests: {},
        epoch: value.epoch,
        readAt: value.readAt
      })
  )

export const homeBotsQuery = defineHostQuery<typeof NO_HOST_LIST_INPUT, HomeComputerBots>({
  family: 'bots.home',
  // No options, so the paired computer's list read joins the worktree read's (home-host-worktree-fetch).
  fetch: async (client, _target, _input, _previous, { hostId }) => {
    const epoch = hostConnectionEpoch(client)
    const answers = await readBotComputerAnswers(client, hostId)
    const emptyGroups: readonly BotGroup[] = []
    // Only the paired computer's own rooms block Home; relayed rooms load independently per winning route.
    const groups = Promise.all(
      answers.map(async (entry) => {
        if (entry.answer.kind !== 'bots') {
          return null
        }
        if (!entry.answer.enabled) {
          return [entry.key, emptyGroups] as const
        }
        if (entry.executionHost !== LOCAL_EXECUTION_HOST_ID) {
          return null
        }
        const listed = await groupList
          .request(client, undefined)
          .then((reply) => groupList.interpret(reply).groups)
          .catch(() => null)
        return listed ? ([entry.key, listed] as const) : null
      })
    )
    // As the Bots list: a computer with bots on and some to ask for is asked its access requests.
    const access = Promise.all(
      answers.map(async (entry) =>
        entry.answer.kind === 'bots' && entry.answer.enabled && entry.answer.bots.length > 0
          ? ([
              entry.key,
              await readHostAccessRequests(
                entry.executionHost === LOCAL_EXECUTION_HOST_ID
                  ? client
                  : scopeRpcClientToExecutionHost(client, entry.executionHost)
              )
            ] as const)
          : null
      )
    )
    const [rooms, asked] = await Promise.all([groups, access])
    // A read that spans a reconnect mixes two connections' counts; it reads again on the newest one.
    if (hostConnectionEpoch(client) !== epoch) {
      throw new ReadCrossedReconnectError()
    }
    const groupsByKey = Object.fromEntries(rooms.filter((read) => read !== null))
    const accessRequests = Object.fromEntries(
      asked.flatMap((read) => (read?.[1] ? [[read[0], read[1]]] : []))
    )
    return { answers, groupsByKey, accessRequests, epoch, readAt: Date.now() }
  },
  staleTime: HOME_BOTS_REFRESH_FLOOR_MS,
  // Home stays mounted for the whole launch; its bots must not empty while it sits under a screen.
  gcTime: Infinity,
  refetchOnWindowFocus: true,
  signal: {
    // A relayed server coming or going changes which bots list and which take a new one.
    events: ['botsChanged', 'relayHostsChanged'],
    floorMs: HOME_BOTS_REFRESH_FLOOR_MS,
    matches: (event) =>
      event.type !== 'botsChanged' ||
      !event.kinds ||
      event.kinds.some((kind) => !LINE_ONLY_KINDS.has(kind))
  },
  persist: {
    version: 1,
    dataSchema: storedHomeBotsSchema,
    strip: storedHomeComputerBots
  }
})

/** One relayed server's bot groups, read independently of its paired computer's bots list. */
export type HomeRelayedBotGroups = {
  /** Null when the read failed or timed out, so the last kept rooms stand. */
  groups: readonly BotGroup[] | null
  epoch: string
  readAt: number
}

export const homeRelayedBotGroupsQuery = defineHostQuery<
  typeof NO_HOST_LIST_INPUT,
  HomeRelayedBotGroups
>({
  family: 'bots.home.relayedGroups',
  fetch: async (client, target) => {
    const epoch = hostConnectionEpoch(client)
    const targetClient = scopeRpcClientToExecutionHost(client, target.exec)
    const groups = await groupList
      .request(targetClient, undefined, { timeoutMs: HOME_RELAYED_BOT_GROUPS_TIMEOUT_MS })
      .then((reply) => groupList.interpret(reply).groups)
      .catch(() => null)
    if (hostConnectionEpoch(client) !== epoch) {
      throw new ReadCrossedReconnectError()
    }
    return { groups, epoch, readAt: Date.now() }
  },
  staleTime: HOME_BOTS_REFRESH_FLOOR_MS,
  gcTime: Infinity,
  retry: false,
  refetchOnWindowFocus: true,
  signal: {
    // Local botsChanged must not re-fan-out relayed group listings; relay inventory changes do.
    events: ['relayHostsChanged'],
    floorMs: HOME_BOTS_REFRESH_FLOOR_MS
  }
})
