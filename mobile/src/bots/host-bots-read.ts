import * as z from 'zod'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import type { ConnectorCloudStatus } from '../../../src/shared/bots/connector-cloud-status'
import {
  BOTS_CREATE_RUNTIME_CAPABILITY,
  BOTS_MOBILE_RUNTIME_CAPABILITY,
  BOTS_SESSION_LINKS_RUNTIME_CAPABILITY,
  BOTS_TEMPLATES_RUNTIME_CAPABILITY
} from '../../../src/shared/bot-runtime-capabilities'
import { folderWorkspaceKey } from '../../../src/shared/workspace/identity/workspace-scope'
import { readProbedHostCapabilities } from '../transport/connection/host-status-probe-operations'
import { readHostStatusReply } from '../query/host-status-query'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'
import type { SendRequestOptions } from '../transport/rpc/unvalidated-rpc-request-port'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'
import { noteListedBots } from './bot-avatar-uploads'
import { publishHostBots } from './host-bot-store'
import {
  captureHostBotsLifetime,
  HostBotsLifetimeEnded,
  isHostBotsLifetimeCurrent,
  mintHostBotsReadSeq,
  onHostBotsKeyDropped,
  sameHostBotsLifetime,
  type HostBotsLifetime
} from './host-bots-lifetime'
import { botsListRead, type PhoneBot } from './host-bots-operations'
import { mobileAgentSessionRefusalText } from '../session/native-chat/agent-session/mobile-agent-session-refusal-text'
import { readAgentSessionErrorRefusal } from '../../../src/shared/agent-session/failures/agent-session-write-failure'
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
      /** The host's Bots switch: off, it lists none and takes no new bot. */
      enabled: boolean
      /** The host is new enough to take bots.create from a phone. */
      takesCreate: boolean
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
      /** The host keeps each bot's read cursor below its oldest unread Needs you item. */
      itemsWatermark?: boolean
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

// Readers that ask while a list is out join it instead of sending their own, only within one lifetime: a reader
// of a newer client or connection sends its own, and the older flight can no longer publish.
type Flight = {
  life: HostBotsLifetime
  client: RpcClient
  /** Its seq, minted once it goes on the wire; joiners read it after it lands. */
  sent: { seq: number }
  promise: Promise<RpcResponse>
}
const flightsByKey = new Map<string, Flight>()

// The flight of a removed key goes with it.
onHostBotsKeyDropped((key) => flightsByKey.delete(key))

/** Sends the list, minting its seq only once it goes on the wire, after `guard` let it. */
function sendBotsList(
  client: RpcClient,
  guard: () => void,
  options: SendRequestOptions | undefined,
  onSeq: (seq: number) => void
): Promise<RpcResponse> {
  const beforeSend = (): void => {
    guard()
    onSeq(mintHostBotsReadSeq())
  }
  return botsListRead.request(client, undefined, { ...options, beforeSend })
}

function joinBotsList(
  client: RpcClient,
  life: HostBotsLifetime,
  guard: () => void
): { flight: Flight } {
  const out = flightsByKey.get(life.key)
  if (out && out.client === client && sameHostBotsLifetime(out.life, life)) {
    return { flight: out }
  }
  const sent = { seq: 0 }
  const promise: Promise<RpcResponse> = sendBotsList(client, guard, undefined, (seq) => {
    sent.seq = seq
  }).finally(() => {
    if (flightsByKey.get(life.key)?.promise === promise) {
      flightsByKey.delete(life.key)
    }
  })
  const flight: Flight = { life, client, sent, promise }
  flightsByKey.set(life.key, flight)
  return { flight }
}

/** The phone's one read of a host's bots, behind the connection's capability check; every reader
 *  shares its flights and its last answer. Never rejects: one host cannot stall the others. A read whose
 *  lifetime (the paired host's registered client and connection, and the key's fence) ended before it
 *  published answers `unreadable`, with no side effect, to every caller. */
export async function readHostBots(
  client: RpcClient,
  key: string,
  options?: SendRequestOptions
): Promise<HostBotsRead> {
  // Before any await: what this read belongs to.
  const life = captureHostBotsLifetime(key, client)
  if (!isHostBotsLifetimeCurrent(life, client)) {
    return { kind: 'unreadable' }
  }
  const guard = (): void => {
    if (!isHostBotsLifetimeCurrent(life, client)) {
      throw new HostBotsLifetimeEnded()
    }
    options?.beforeSend?.()
  }
  try {
    const capabilities = readProbedHostCapabilities(await readHostStatusReply(client, options))
    if (options?.signal?.aborted || !isHostBotsLifetimeCurrent(life, client)) {
      return { kind: 'unreadable' }
    }
    options?.beforeSend?.()
    if (capabilities === null) {
      return { kind: 'unreadable' }
    }
    if (!capabilities.includes(BOTS_MOBILE_RUNTIME_CAPABILITY)) {
      return { kind: 'no-capability' }
    }
    let seq = 0
    let response: RpcResponse
    if (options) {
      response = await sendBotsList(client, guard, options, (minted) => {
        seq = minted
      })
    } else {
      const { flight } = joinBotsList(client, life, guard)
      response = await flight.promise
      seq = flight.sent.seq
    }
    const reply = botsListRead.interpret(response)
    if (!reply.accepted) {
      return { kind: 'unreadable' }
    }
    const read: HostBotsRead = {
      kind: 'bots',
      ...reply.value,
      ...(capabilities.includes(BOTS_SESSION_LINKS_RUNTIME_CAPABILITY)
        ? { sessionItemLinks: true as const }
        : {}),
      takesCreate: capabilities.includes(BOTS_CREATE_RUNTIME_CAPABILITY),
      takesTemplates: capabilities.includes(BOTS_TEMPLATES_RUNTIME_CAPABILITY)
    }
    if (options?.signal?.aborted) {
      return { kind: 'unreadable' }
    }
    options?.beforeSend?.()
    // Before any side effect: a read that outlived its lifetime, or an older one than the last published,
    // publishes nothing and answers nothing.
    if (!publishHostBots(key, read, { life, client, seq })) {
      return { kind: 'unreadable' }
    }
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
