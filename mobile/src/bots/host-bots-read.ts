import * as z from 'zod'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import type { ConnectorCloudStatus } from '../../../src/shared/bots/connector-cloud-status'
import {
  BOTS_CREATE_RUNTIME_CAPABILITY,
  BOTS_GROUPS_RUNTIME_CAPABILITY,
  BOTS_MOBILE_RUNTIME_CAPABILITY,
  BOTS_SESSION_LINKS_RUNTIME_CAPABILITY,
  BOTS_TEMPLATES_RUNTIME_CAPABILITY
} from '../../../src/shared/bot-runtime-capabilities'
import { folderWorkspaceKey } from '../../../src/shared/workspace/identity/workspace-scope'
import { readProbedHostCapabilities } from '../transport/connection/host-status-probe-operations'
import type { MobileRelayHost } from '../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { RelayHostsFeed } from '../worktree/execution-hosts/relay-hosts-feed'
import { hostConnectionEpoch, readHostStatusReply } from '../query/host-status-query'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'
import type { SendRequestOptions } from '../transport/rpc/unvalidated-rpc-request-port'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'
import { noteListedBots } from './bot-avatar-uploads'
import { publishHostBots } from './host-bot-store'
import { botsListRead, type PhoneBot } from './host-bots-operations'
import { mobileAgentSessionRefusalText } from '../session/native-chat/agent-session/mobile-agent-session-refusal-text'
import { readAgentSessionErrorRefusal } from '../../../src/shared/agent-session/failures/agent-session-write-failure'
import type { BotFolderMirror } from '../../../src/shared/bots/bot-folder-mirror'
import type { BotMachineGroups } from '../../../src/shared/bots/bot-machine-groups'
import type { BotSidebarView } from '../../../src/shared/bots/bot-sidebar-view'
import type { BotListWaits } from '../../../src/shared/bots/bot-list-waits'
import { translate } from '../i18n/mobile-i18n'

/** What a link or count needs of a bot; every reader gets the full `PhoneBot`. */
export type HostBot = Pick<PhoneBot, 'id' | 'name' | 'folderWorkspaceId'>

/** What one paired host said about its bots; `no-capability` is a host too old to list them for phones. */
export type HostBotsAnswer =
  | { kind: 'bots'; bots: HostBot[]; sessionItemLinks?: true }
  | { kind: 'no-capability' }
  | { kind: 'unreadable' }

export type HostBotsRead =
  | {
      kind: 'bots'
      bots: PhoneBot[]
      hideBotCreated: boolean
      view: BotSidebarView
      folders?: BotFolderMirror
      /** The computer as a Bots section; absent from an older host. */
      machine?: { id: string; name: string }
      /** This person's layout by machine, when the computer keeps one for them. */
      machineGroups?: BotMachineGroups
      /** The host's Bots switch: off, it lists none and takes no new bot. */
      enabled: boolean
      /** The host is new enough to take bots.create from a phone. */
      takesCreate: boolean
      /** The host makes group rooms; not kept, so only a live read offers New group. */
      takesGroups?: true
      sessionItemLinks?: true
      /** The host makes bots from template packages; older ones take only the five seed-only templates. */
      takesTemplates: boolean
      /** Each bot's waits still waiting, by bot id; empty from an older host. */
      waits: BotListWaits
      /** Each bot's Needs you items that aren't stale, by bot id; empty from an older host. */
      needsYou: Readonly<Record<string, number>>
      /** When those counts next change, as one goes stale or a snoozed one comes back. */
      needsYouChangeInMs?: number
      /** The host's Orca Cloud link; absent from an older host, which keeps today's card line. */
      connectorStatus?: ConnectorCloudStatus
      /** Its Orca Cloud answers an event in that event's thread, for an automation's results. */
      threadReplies?: boolean
    }
  | { kind: 'no-capability' }
  | { kind: 'unreadable' }

/** Names one execution host as the phone reaches it: the paired host, or a server it relays. */
export function hostBotsKey(
  pairedHostId: string,
  executionHostId: string = LOCAL_EXECUTION_HOST_ID
): string {
  return `${pairedHostId}\n${executionHostId}`
}

/** The paired host a `hostBotsKey` names; a bare id (one paired computer's own screen) is undefined. */
export function pairedHostIdOfBotsKey(key: string): string | undefined {
  const newline = key.indexOf('\n')
  return newline === -1 ? undefined : key.slice(0, newline)
}

// Scoped views share a client across relay returns. Detail readers need the listing's generation too.
export const botRelayFeeds = new WeakMap<RpcClient, RelayHostsFeed>()
const botListFlights = new WeakMap<RpcClient, Map<string, Promise<RpcResponse>>>()

const installs = new WeakMap<readonly MobileRelayHost[], Map<string, string | null>>()
export function relayInstall(feed: RelayHostsFeed | undefined, exec: string) {
  const hosts = feed?.getAllSnapshot()
  if (!hosts) {
    return undefined
  }
  let index = installs.get(hosts)
  if (!index) {
    index = new Map(hosts.map((h) => [h.hostId, h.installationId ?? null]))
    installs.set(hosts, index)
  }
  return index.get(exec)
}

function joinBotsList(client: RpcClient, key: string): Promise<RpcResponse> {
  const flights = botListFlights.get(client) ?? new Map<string, Promise<RpcResponse>>()
  botListFlights.set(client, flights)
  const out = flights.get(key)
  if (out) {
    return out
  }
  const flight = botsListRead.request(client).finally(() => flights.delete(key))
  flights.set(key, flight)
  return flight
}

/** The phone's one read of a host's bots, behind the connection's capability check; every reader
 *  shares its flights and its last answer. Never rejects: one host cannot stall the others. */
export async function readHostBots(
  client: RpcClient,
  key: string,
  options?: SendRequestOptions
): Promise<HostBotsRead> {
  try {
    const exec = key.slice(key.indexOf('\n') + 1)
    const generation = () => {
      const feed = botRelayFeeds.get(client)
      const install = relayInstall(feed, exec)
      const returns = feed?.getServerReturns(exec)?.count
      return JSON.stringify([key, hostConnectionEpoch(client), install, returns])
    }
    const started = generation()
    const capabilities = readProbedHostCapabilities(await readHostStatusReply(client, options))
    if (options?.signal?.aborted) {
      return { kind: 'unreadable' }
    }
    options?.beforeSend?.()
    if (capabilities === null || started !== generation()) {
      return { kind: 'unreadable' }
    }
    if (!capabilities.includes(BOTS_MOBILE_RUNTIME_CAPABILITY)) {
      return { kind: 'no-capability' }
    }
    const reply = botsListRead.interpret(
      await (options && Object.keys(options).some((field) => field !== 'beforeSend')
        ? botsListRead.request(client, undefined, options)
        : joinBotsList(client, started))
    )
    if (!reply.accepted || started !== generation()) {
      return { kind: 'unreadable' }
    }
    const read: HostBotsRead = {
      kind: 'bots',
      ...reply.value,
      ...(capabilities.includes(BOTS_SESSION_LINKS_RUNTIME_CAPABILITY)
        ? { sessionItemLinks: true as const }
        : {}),
      takesCreate: capabilities.includes(BOTS_CREATE_RUNTIME_CAPABILITY),
      ...(capabilities.includes(BOTS_GROUPS_RUNTIME_CAPABILITY)
        ? { takesGroups: true as const }
        : {}),
      takesTemplates: capabilities.includes(BOTS_TEMPLATES_RUNTIME_CAPABILITY)
    }
    if (options?.signal?.aborted) {
      return { kind: 'unreadable' }
    }
    options?.beforeSend?.()
    publishHostBots(key, read)
    noteListedBots(client, key, read.bots)
    return read
  } catch {
    return { kind: 'unreadable' }
  }
}

const botHomeChatOpen = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.chat.open',
    method: 'bots.chat.open',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-home-chat', z.object({ sessionId: z.string().min(1) }))
  })
)

/** This account's Home Chat with the agent, started by the host on first open (a shared agent's host
 *  opens the teammate's own); throws when it failed other than by the host's refusal. */
export async function openBotHomeChat(
  client: RpcClient,
  botId: string,
  options?: SendRequestOptions,
  /** The computer's shared update line, so a refusal only an update fixes names it. */
  hostUpdate?: string
): Promise<{ sessionId: string } | { refusal: string }> {
  try {
    return botHomeChatOpen.interpret(await botHomeChatOpen.request(client, { botId }, options))
  } catch (error) {
    const refusal = readAgentSessionErrorRefusal(error)
    if (refusal) {
      return { refusal: mobileAgentSessionRefusalText(refusal, translate, hostUpdate) }
    }
    throw error
  }
}

// The desktop's open: a bot that never ran has no Home Chat until the host starts one. Bots switched off refuse; the workspace still opens.
/** Resolves with the Home Chat's session once it opened, else why the host refused to start it
 *  (null when it failed otherwise). */
export async function ensureBotHomeChat(
  client: RpcClient,
  botId: string,
  options?: SendRequestOptions,
  /** The computer's shared update line, so a refusal only an update fixes names it. */
  hostUpdate?: string
): Promise<{ sessionId: string | null; refusal: string | null }> {
  try {
    const opened = await openBotHomeChat(client, botId, options, hostUpdate)
    return 'refusal' in opened
      ? { sessionId: null, refusal: opened.refusal }
      : { sessionId: opened.sessionId, refusal: null }
  } catch {
    // Opening the workspace without the chat beats not opening it.
    return { sessionId: null, refusal: null }
  }
}

/** The worktree id a bot's home folder workspace carries in `worktree.ps`. */
export function botHomeWorktreeId(bot: Pick<HostBot, 'folderWorkspaceId'>): string {
  return folderWorkspaceKey(bot.folderWorkspaceId)
}
