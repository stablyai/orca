import type { Query, QueryClient } from '@tanstack/react-query'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import type { TerminalQuickCommandProjectSetup } from '../../../../src/shared/terminal/quick-commands/terminal-quick-command-project-scope'
import type { TerminalQuickCommand } from '../../../../src/shared/terminal/quick-commands/terminal-quick-command-types'
import {
  applyTerminalQuickCommandMutation,
  parseNormalizedTerminalQuickCommands,
  type TerminalQuickCommandMutation
} from '../../../../src/shared/terminal/quick-commands/terminal-quick-commands'
import { defineHostQuery } from '../../query/host-query'
import { markHostQueryStale } from '../../query/host-event-router'
import { hostQueryKey, type HostQueryKey, type HostQueryTarget } from '../../query/host-query-key'
import { readViewBase } from '../../query/host-read-client'
import { settingsSignal } from '../../query/settings-query-signal'
import { isLogicalClientCutoverError } from '../../transport/connection/logical-client-cutover-error'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { refusedRpcMessageOrFallback } from '../../transport/rpc/rpc-refusal-message'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import {
  quickCommandProjectSetupsRead,
  quickCommandsRead,
  quickCommandsWrite
} from './mobile-quick-command-operations'

export const QUICK_COMMANDS_INPUT = {}
// The desktop answers Quick Commands itself (MOBILE_RPC_METHOD_ROUTES), so each paired host has one list.
export const QUICK_COMMANDS_TARGET: HostQueryTarget = { exec: LOCAL_EXECUTION_HOST_ID }
const QUICK_COMMANDS_FAMILY = 'settings.terminalQuickCommands'

export function quickCommandsQueryKey(hostId: string): HostQueryKey {
  return hostQueryKey(hostId, QUICK_COMMANDS_FAMILY, QUICK_COMMANDS_TARGET, QUICK_COMMANDS_INPUT)
}

type PendingWrite = { id: number; mutation: TerminalQuickCommandMutation }

// One per cache, host and client: each saved reply bumps `settled` so an older read can't replace it.
type WriteLane = {
  client: RpcClient
  confirmed: TerminalQuickCommand[]
  pending: PendingWrite[]
  nextId: number
  settled: number
}

// The queue outlives the lane: a save through a new workspace route still reaches the desktop after older ones.
type HostWrites = { lane: WriteLane | undefined; queue: Promise<void> }

const hostWrites = new WeakMap<QueryClient, Map<string, HostWrites>>()

function writesOf(queryClient: QueryClient, hostId: string): HostWrites {
  let hosts = hostWrites.get(queryClient)
  if (!hosts) {
    hosts = new Map()
    hostWrites.set(queryClient, hosts)
  }
  let writes = hosts.get(hostId)
  if (!writes) {
    writes = { lane: undefined, queue: Promise.resolve() }
    hosts.set(hostId, writes)
  }
  return writes
}

// A replaced client's saves no longer speak for the list, so its lane is dropped; they still send first.
function laneForClient(writes: HostWrites, client: RpcClient): WriteLane | undefined {
  if (writes.lane && writes.lane.client !== readViewBase(client)) {
    writes.lane = undefined
  }
  return writes.lane
}

const LOAD_CUTOVER_MAX_RETRIES = 5

function withPending(lane: WriteLane): TerminalQuickCommand[] {
  return lane.pending.reduce(
    (current, write) => applyTerminalQuickCommandMutation(current, write.mutation),
    lane.confirmed
  )
}

// Relay-to-direct cutover can reject reads while still connected; replay instead of leaving the list empty.
async function requestWithCutoverRetry(request: () => Promise<RpcResponse>): Promise<RpcResponse> {
  for (let migrationRetry = 0; ; migrationRetry += 1) {
    try {
      return await request()
    } catch (error) {
      if (!isLogicalClientCutoverError(error) || migrationRetry >= LOAD_CUTOVER_MAX_RETRIES) {
        throw error
      }
    }
  }
}

class QuickCommandsReplyError extends Error {
  constructor(readonly hostMessage: string | undefined) {
    super(hostMessage ?? 'Unreadable quick commands reply')
  }
}

export function quickCommandsErrorText(error: unknown): string | undefined {
  if (error instanceof QuickCommandsReplyError) {
    return error.hostMessage
  }
  return error instanceof Error ? error.message || undefined : undefined
}

// A malformed list is an error, never an empty list: adopting it would erase host commands on the next save.
function parseQuickCommands(
  response: RpcResponse,
  read: typeof quickCommandsRead | typeof quickCommandsWrite
): TerminalQuickCommand[] {
  let parsed
  try {
    parsed = parseNormalizedTerminalQuickCommands(read.interpret(response))
  } catch (error) {
    throw new QuickCommandsReplyError(refusedRpcMessageOrFallback(error, '') || undefined)
  }
  if (!parsed) {
    throw new QuickCommandsReplyError(undefined)
  }
  return parsed
}

export const quickCommandsQuery = defineHostQuery<
  typeof QUICK_COMMANDS_INPUT,
  TerminalQuickCommand[]
>({
  family: QUICK_COMMANDS_FAMILY,
  // A host without settingsChanged gets a reread on every mount and foreground, behind the cached copy.
  staleTime: 0,
  refetchOnWindowFocus: true,
  signal: settingsSignal(['terminalQuickCommands']),
  fetch: async (client, _target, _input, _previous, { hostId, queryClient }) => {
    const writes = queryClient && writesOf(queryClient, hostId)
    const lane = writes && laneForClient(writes, client)
    await writes?.queue
    const settledBefore = lane?.settled ?? 0
    const response = await requestWithCutoverRetry(() => quickCommandsRead.request(client))
    const commands = parseQuickCommands(response, quickCommandsRead)
    const current = writes?.lane
    if (!current) {
      return commands
    }
    // A newer client's lane outranks a read sent on the client it replaced.
    if (current.client !== readViewBase(client)) {
      return withPending(current)
    }
    const settledSinceRead = current === lane ? current.settled - settledBefore : current.settled
    if (settledSinceRead === 0) {
      current.confirmed = commands
    }
    return withPending(current)
  }
})

// Unlike the list, the workspace's execution host answers its own setups, so `exec` is that host.
export const quickCommandProjectSetupsQuery = defineHostQuery<
  typeof QUICK_COMMANDS_INPUT,
  readonly TerminalQuickCommandProjectSetup[]
>({
  family: 'projectHostSetup.quickCommands',
  // Older hosts and relayed servers signal no repo changes, so an old answer is reread.
  staleTime: 60_000,
  refetchOnWindowFocus: true,
  signal: { events: ['reposChanged'] },
  fetch: async (client) => {
    const response = await requestWithCutoverRetry(() =>
      quickCommandProjectSetupsRead.request(client)
    )
    const setups = quickCommandProjectSetupsRead.interpret(response)
    // A refusal means exact repoId matching; an older answer's links would offer a prompt in the wrong checkout.
    return setups.accepted ? setups.value.setups : []
  }
})

// An unpaired host's queries are gone, so a save settling later must not bring its list back.
function showOnEntry(
  queryClient: QueryClient,
  entry: Query<TerminalQuickCommand[]>,
  commands: TerminalQuickCommand[]
): void {
  if (queryClient.getQueryCache().find({ queryKey: entry.queryKey, exact: true }) !== entry) {
    return
  }
  // setQueryData clears a settings change's stale mark, and this list may predate that change.
  const stale = entry.state.isInvalidated
  queryClient.setQueryData(entry.queryKey, commands)
  if (stale) {
    void markHostQueryStale(queryClient, entry)
  }
}

export type QuickCommandSaveOutcome = {
  ok: boolean
  message?: string
  superseded: boolean
}

export async function saveQuickCommandMutation(
  queryClient: QueryClient,
  host: { hostId: string; client: RpcClient },
  mutation: TerminalQuickCommandMutation
): Promise<QuickCommandSaveOutcome | null> {
  const { hostId, client } = host
  const entry = queryClient
    .getQueryCache()
    .find<TerminalQuickCommand[]>({ queryKey: quickCommandsQueryKey(hostId), exact: true })
  const shown = entry?.state.data
  if (!entry || shown === undefined) {
    return null
  }
  const writes = writesOf(queryClient, hostId)
  let lane = laneForClient(writes, client)
  if (!lane) {
    lane = { client: readViewBase(client), confirmed: shown, pending: [], nextId: 0, settled: 0 }
    writes.lane = lane
  }
  const owned = lane
  const write: PendingWrite = { id: (owned.nextId += 1), mutation }
  owned.pending.push(write)
  showOnEntry(queryClient, entry, applyTerminalQuickCommandMutation(shown, mutation))

  const send = async (): Promise<QuickCommandSaveOutcome> => {
    let outcome: Omit<QuickCommandSaveOutcome, 'superseded'>
    try {
      owned.confirmed = parseQuickCommands(
        await quickCommandsWrite.request(client, { mutation }),
        quickCommandsWrite
      )
      owned.settled += 1
      outcome = { ok: true }
    } catch (error) {
      // Nothing new from the host, so a read already out still holds the freshest list.
      outcome = { ok: false, message: quickCommandsErrorText(error) }
    }
    owned.pending = owned.pending.filter((pending) => pending.id !== write.id)
    if (writes.lane === owned) {
      showOnEntry(queryClient, entry, withPending(owned))
    }
    return { ...outcome, superseded: owned.pending.some((pending) => pending.id > write.id) }
  }
  const request = writes.queue.then(send, send)
  writes.queue = request.then(
    () => undefined,
    () => undefined
  )
  return await request
}
