import type { ExpectedRuntimeSource } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import * as z from 'zod'
import { isRecord } from '#shared/validation/record'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { ConnectorCloudStatus } from '#shared/bots/connectors/connector-cloud-status'
import {
  BOTS_CREATE_RUNTIME_CAPABILITY,
  BOTS_GROUPS_RUNTIME_CAPABILITY,
  BOTS_MOBILE_RUNTIME_CAPABILITY,
  BOTS_SESSION_LINKS_RUNTIME_CAPABILITY,
  BOTS_TEMPLATES_RUNTIME_CAPABILITY
} from '#shared/bot-runtime-capabilities'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { MobileRelayHost } from '#shared/remote-runtime/relay/mobile-relay-hosts-contract'
import {
  relayHostsFeed,
  type RelayHostsFeed
} from '../../worktree/execution-hosts/relay-hosts-feed'
import { readViewBase } from '../../query/host-read-client'
import {
  decodeHostStatusReply,
  hostConnectionEpoch,
  readHostStatusReply
} from '../../query/host-status-query'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type { SendRequestOptions } from '../../transport/rpc/unvalidated-rpc-request-port'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import { noteListedBots } from '../avatars/bot-avatar-uploads'
import { keepMentionBotListing } from '../hosts/kept-mention-bot-listings'
import {
  pendingHostBotReads,
  publishHostBots,
  setBotHostKeys,
  type PendingHostBotRead
} from './host-bot-store'
import { botsListRead, type PhoneBot } from './host-bots-operations'
import { mobileAgentSessionRefusalText } from '../../session/native-chat/agent-session/mobile-agent-session-refusal-text'
import { readAgentSessionErrorRefusal } from '#shared/agent-session/failures/agent-session-write-failure'
import type { BotFolderMirror } from '#shared/bots/folders/bot-folder-mirror'
import type { BotSidebarView } from '#shared/bots/sidebar/bot-sidebar-view'
import type { BotListWaits } from '#shared/bots/automations/bot-list-waits'
import { translate } from '../../i18n/mobile-i18n'

/** What a link or count needs of a bot; every reader gets the full `PhoneBot`. */
export type HostBot = Pick<PhoneBot, 'id' | 'name' | 'folderWorkspaceId'> &
  Partial<Pick<PhoneBot, 'shareViewer'>>

export type HostBotsRead =
  | {
      kind: 'bots'
      bots: PhoneBot[]
      incomplete?: true
      missingSenders?: ReadonlySet<string>
      listedInstallationId?: string | null
      listedRuntimeId?: string
      listedPeer?: string
      listedEpoch?: string
      hideBotCreated: boolean
      view: BotSidebarView
      folders?: BotFolderMirror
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
      /** Whether its Orca account has Microsoft Teams, where the host knows. */
      teams?: boolean
      /** The folders here of the bots that another computer has now. */
      movedHomes?: readonly string[]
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

/** The execution host a `hostBotsKey` names; undefined for a bare id or empty key. */
export function executionHostOfBotsKey(key: string): string | undefined {
  const newline = key.indexOf('\n')
  return newline === -1 ? undefined : key.slice(newline + 1) || undefined
}

const clientIds = new WeakMap<RpcClient, number>()
let nextClientId = 0

export function botClientId(client: RpcClient): number {
  const base = readViewBase(client)
  let id = clientIds.get(base)
  if (id === undefined) {
    id = ++nextClientId
    clientIds.set(base, id)
  }
  return id
}

// A relayed list can arrive through a scoped query view or the same desktop's scoped live client.
export function botListSource(client: RpcClient): number {
  const route = readViewBase(client).requestRoute?.(undefined)
  return botClientId(route?.intermediary ?? route?.client ?? client)
}

export const botListEpoch = (
  client: RpcClient,
  exec: string,
  feed?: RelayHostsFeed | null
): string =>
  `${botListSource(client)}\0${hostConnectionEpoch(client)}\0${exec !== LOCAL_EXECUTION_HOST_ID ? (feed?.getServerReturns(exec)?.count ?? 0) : 0}`

// Scoped views share a client across relay returns. Detail readers need the listing's generation too.
export const botRelayFeeds = new WeakMap<RpcClient, RelayHostsFeed>()

export const botRelayFeed = (client: RpcClient) =>
  botRelayFeeds.get(client) ?? botRelayFeeds.get(readViewBase(client))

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

function joinBotsList(
  client: RpcClient,
  read: PendingHostBotRead,
  epoch: string
): Promise<RpcResponse> {
  if (read.flight?.epoch === epoch) {
    return read.flight.reply
  }
  const reply = botsListRead.request(client).finally(() => {
    if (read.flight?.reply === reply) {
      read.flight = undefined
    }
  })
  read.flight = { epoch, reply }
  return reply
}

// A relay still sends the whole list. Only decode the departing senders.
function roomSenders(response: RpcResponse, missing: Set<string>): RpcResponse | undefined {
  if (!response.ok || !isRecord(response.result) || !Array.isArray(response.result.bots)) {
    return
  }
  const { botsEnabled, hideBotCreatedWorkspaces } = response.result
  const bots: unknown[] = []
  for (const row of response.result.bots) {
    if (!isRecord(row) || typeof row.id !== 'string' || !row.id) {
      return
    }
    // A malformed sender still proves that its ID is present.
    if (missing.delete(row.id)) {
      bots.push(row)
    }
  }
  return { ...response, result: { bots, botsEnabled, hideBotCreatedWorkspaces } }
}

function readBotListing(response: RpcResponse, senders?: ReadonlySet<string>) {
  const missingSenders = senders && new Set(senders)
  const list = missingSenders ? roomSenders(response, missingSenders) : response
  if (!list) {
    return
  }
  const reply = botsListRead.interpret(list)
  if (!reply.accepted || (missingSenders && !reply.value.enabled)) {
    return
  }
  return missingSenders ? { ...reply.value, missingSenders } : reply.value
}

/** Keeps a server's complete list for `@` while it is away, if the server's own id is the one its computer lists. */
function keepForMentions(
  client: RpcClient,
  key: string,
  read: Extract<HostBotsRead, { kind: 'bots' }>,
  installation: string | undefined,
  relayed?: string
): void {
  const desktop = readViewBase(client).requestRoute?.(undefined)?.intermediary
  const [pairedHostId, exec] = [pairedHostIdOfBotsKey(key), executionHostOfBotsKey(key)]
  if (desktop && pairedHostId && exec && !read.incomplete) {
    const listed = relayed ?? relayInstall(relayHostsFeed(desktop), exec)
    if (listed && listed === installation) {
      keepMentionBotListing(pairedHostId, exec, listed, read.bots)
    }
  }
}

/** The phone's one read of a host's bots, behind the connection's capability check; every reader
 *  shares its flights and its last answer. Never rejects: one host cannot stall the others. */
export async function readHostBots(
  client: RpcClient,
  key: string,
  options?: SendRequestOptions,
  wanted?: () => boolean,
  relay?: { installationId?: string; bindPeer: boolean; roomCheck?: ReadonlySet<string> }
): Promise<HostBotsRead> {
  const source = botListSource(client)
  let owner = pendingHostBotReads.get(key)
  if (owner?.source !== source) {
    if (owner && relay?.roomCheck) {
      return { kind: 'unreadable' }
    }
    owner = { source, readers: 0 }
    pendingHostBotReads.set(key, owner)
  }
  owner.readers++
  const current = () =>
    pendingHostBotReads.get(key) === owner && !options?.signal?.aborted && (wanted?.() ?? true)
  try {
    const exec = key.slice(key.indexOf('\n') + 1)
    const generation = () => {
      const feed = botRelayFeed(client)
      const install = relayInstall(feed, exec)
      const returns = feed?.getServerReturns(exec)?.count
      return JSON.stringify([key, hostConnectionEpoch(client), install, returns])
    }
    const initial = client.getState?.() === 'connected' ? generation() : null
    const statusReply = await readHostStatusReply(client, options)
    const probe = decodeHostStatusReply(statusReply)
    const status = probe?.status
    const capabilities = probe ? (status?.capabilities ?? []) : null
    if (!current()) {
      return { kind: 'unreadable' }
    }
    options?.beforeSend?.()
    // The capability probe can wait for the first connection.
    const epoch = generation()
    if (capabilities === null || (initial !== null && initial !== epoch)) {
      return { kind: 'unreadable' }
    }
    if (!capabilities.includes(BOTS_MOBILE_RUNTIME_CAPABILITY)) {
      return { kind: 'no-capability' }
    }
    const installation = status?.hostDescriptor?.installationId
    if (relay?.installationId && installation && relay.installationId !== installation) {
      return { kind: 'unreadable' }
    }
    const peer = status?.peerFingerprint
    if (relay?.bindPeer && typeof peer === 'string') {
      options = { ...options, envelope: { ...options?.envelope, expectedPeerFingerprint: peer } }
    }
    const response = await (options && Object.keys(options).some((field) => field !== 'beforeSend')
      ? botsListRead.request(client, undefined, options)
      : joinBotsList(client, owner, epoch))
    const listing = readBotListing(response, relay?.roomCheck)
    const statusRuntime = statusReply._meta?.runtimeId ?? status?.runtimeId
    const listRuntime = response._meta?.runtimeId
    if (
      !listing ||
      epoch !== generation() ||
      ((relay || options?.signal) && statusRuntime && listRuntime && statusRuntime !== listRuntime)
    ) {
      return { kind: 'unreadable' }
    }
    const read: HostBotsRead = {
      kind: 'bots',
      ...listing,
      ...(capabilities.includes(BOTS_SESSION_LINKS_RUNTIME_CAPABILITY)
        ? { sessionItemLinks: true as const }
        : {}),
      takesCreate: capabilities.includes(BOTS_CREATE_RUNTIME_CAPABILITY),
      ...(capabilities.includes(BOTS_GROUPS_RUNTIME_CAPABILITY)
        ? { takesGroups: true as const }
        : {}),
      takesTemplates: capabilities.includes(BOTS_TEMPLATES_RUNTIME_CAPABILITY)
    }
    if (!current()) {
      return { kind: 'unreadable' }
    }
    // A room can check a former sender without changing the host-wide folder catalog.
    if (read.missingSenders) {
      setBotHostKeys(key, read.bots)
      return read
    }
    options?.beforeSend?.()
    const feed = botRelayFeed(client)
    const verifiedInstall = installation ?? relayInstall(feed, exec) ?? null
    const listedEpoch = botListEpoch(client, exec, feed)
    if (options?.signal) {
      read.listedRuntimeId = status?.runtimeId
      read.listedInstallationId = verifiedInstall
      read.listedEpoch = listedEpoch
    }
    if (options?.signal || relay?.bindPeer) {
      read.listedPeer = typeof peer === 'string' ? peer : undefined
    }
    publishHostBots(key, read, source, verifiedInstall, listedEpoch)
    noteListedBots(client, key, read.bots)
    if (statusReply._meta?.runtimeId === listRuntime) {
      keepForMentions(client, key, read, installation, relay?.installationId)
    }
    return read
  } catch {
    return { kind: 'unreadable' }
  } finally {
    if (--owner.readers === 0 && pendingHostBotReads.get(key) === owner) {
      pendingHostBotReads.delete(key)
    }
  }
}

export function botHostChanged(error: unknown): boolean {
  const code = error && typeof error === 'object' && 'code' in error && error.code
  return (
    code === 'runtime_source_mismatch' ||
    code === 'runtime_source_unverifiable' ||
    code === 'runtime_environment_changed'
  )
}

class UnverifiedBotHomeError extends Error {}

export type BotHomeSource = { runtimeId: string; sourceId?: string }

type HomeOptions = SendRequestOptions & { source?: BotHomeSource }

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
  options?: HomeOptions,
  /** The computer's shared update line, so a refusal only an update fixes names it. */
  hostUpdate?: string
): Promise<{ sessionId: string } | { refusal: string }> {
  const { source, ...request } = options ?? {}
  if (source?.sourceId) {
    const expectedRuntimeSource: ExpectedRuntimeSource = {
      sourceId: source.sourceId,
      runtimeId: source.runtimeId
    }
    request.envelope = { ...request.envelope, expectedRuntimeSource }
  }
  let awaitingReply = !!source
  try {
    const response = await botHomeChatOpen.request(client, { botId }, source ? request : options)
    awaitingReply = false
    if (source && response._meta?.runtimeId !== source.runtimeId) {
      throw new UnverifiedBotHomeError()
    }
    return botHomeChatOpen.interpret(response)
  } catch (error) {
    if (awaitingReply) {
      throw new UnverifiedBotHomeError()
    }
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
  options?: HomeOptions,
  /** The computer's shared update line, so a refusal only an update fixes names it. */
  hostUpdate?: string
): Promise<{ sessionId: string | null; refusal: string | null; unverified?: boolean }> {
  try {
    const opened = await openBotHomeChat(client, botId, options, hostUpdate)
    return 'refusal' in opened
      ? { sessionId: null, refusal: opened.refusal }
      : { sessionId: opened.sessionId, refusal: null }
  } catch (error) {
    // A verified host can fail to start Chat and still open its workspace.
    const unverified = error instanceof UnverifiedBotHomeError || botHostChanged(error)
    return { sessionId: null, refusal: null, unverified }
  }
}

/** The worktree id a bot's home folder workspace carries in `worktree.ps`. */
export function botHomeWorktreeId(bot: Pick<HostBot, 'folderWorkspaceId'>): string {
  return folderWorkspaceKey(bot.folderWorkspaceId)
}
