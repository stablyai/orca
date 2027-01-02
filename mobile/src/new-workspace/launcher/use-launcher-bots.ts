import { MOBILE_RELAY_PEER_BINDING_RUNTIME_CAPABILITY } from '#shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { useWorkspacePeerRouteSupport } from '../../navigation/use-workspace-peer-route-support'
import { peerBoundRpcClient } from '../../worktree/execution-hosts/peer-bound-rpc-client'
import { useEffect, useMemo, useState } from 'react'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import type { AgentSessionHistoryPage } from '#shared/agent-session/agent-session-wire'
import { readAgentSessionErrorRefusal } from '#shared/agent-session/failures/agent-session-write-failure'
import { agentSessionRowId } from '#shared/agent-session/view/structured-agent-session-host-tab-id'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { botSessionStart } from '../../bots/core/bot-sheet-operations'
import { botHomeWorktreeId, hostBotsKey, readHostBots } from '../../bots/core/host-bots-read'
import { useListedHostBots } from '../../bots/core/host-bot-store'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { callAgentSession } from '../../session/native-chat/agent-session/mobile-structured-agent-session-rpc'
import { structuredSessionOperationId } from '../../session/native-chat/agent-session/structured-session-operation-id'
import { sendMobileStructuredAgentSessionMessage } from '../../session/native-chat/agent-session/mobile-structured-agent-session-send'
import { agentPromptNotSentMessage } from '../../session/agent-launch/mobile-prompted-agent-launch'
import { seedLauncherChatDraft } from '../creation/seed-launcher-chat-draft'
import { translate } from '../../i18n/mobile-i18n'
import { HOST_LIST_TARGET } from '../../host-screen/catalog/host-list-queries'
import { defineHostQuery, readHostQueryLive, useHostQueries } from '../../query/host-query'
import { hostQueryKey } from '../../query/host-query-key'
import { ReadCrossedReconnectError } from '../../query/host-query-errors'
import { hostConnectionEpoch } from '../../query/host-status-query'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { scopeRpcClientToExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { LauncherPhotos } from './launcher-bot-photos'
import { readBotChoice, type LauncherBotChoice } from './launcher-last-choice'
import type { useLauncherDraft } from './use-launcher-draft'
import { lostReplyOrFailure, type LauncherThreadStart } from './start-launcher-thread'

type ListedBots = NonNullable<ReturnType<typeof useListedHostBots>>
export type LauncherBot = {
  /** Two computers can each have a bot with the same id. */
  key: string
  name: string
  bot: ListedBots[number]
  hostKey: string
  expectedPeerFingerprint?: string
  executionHost: ExecutionHostId
  /** The server it runs on; undefined on the paired computer. */
  computer: string | undefined
}

export const launcherBotFullName = ({ name, computer }: LauncherBot): string =>
  [name, computer].filter(Boolean).join(', ')

type BotListing = {
  peer?: string
  /** The computer's Bots switch. */
  enabled: boolean | undefined
  bots: ListedBots
  needsYou: Readonly<Record<string, number>>
  needsYouChangeInMs?: number
}

// Each computer answers for itself, so a slow server never holds back the others' bots.
const launcherBotsQuery = defineHostQuery<
  { server: ExecutionHostId; bindPeer: boolean },
  BotListing
>({
  family: 'bots.launcher',
  fetch: async (client, _target, { server, bindPeer }, _previous, { hostId, live }) => {
    const epoch = hostConnectionEpoch(client)
    const read = await readHostBots(
      server === LOCAL_EXECUTION_HOST_ID ? client : scopeRpcClientToExecutionHost(client, server),
      hostBotsKey(hostId, server),
      live ? { failWhenDisconnected: true } : undefined,
      undefined,
      bindPeer ? { bindPeer } : undefined
    )
    if (hostConnectionEpoch(client) !== epoch) {
      throw new ReadCrossedReconnectError()
    }
    if (read.kind === 'unreadable') {
      throw new Error('bots_unreadable')
    }
    return read.kind === 'bots'
      ? {
          peer: bindPeer ? read.listedPeer : undefined,
          enabled: read.enabled,
          bots: read.bots,
          needsYou: read.needsYou,
          ...(read.needsYouChangeInMs !== undefined
            ? { needsYouChangeInMs: read.needsYouChangeInMs }
            : {})
        }
      : { enabled: undefined, bots: [], needsYou: {} }
  },
  staleTime: 3000,
  gcTime: 30 * 60_000,
  signal: {
    events: ['botsChanged'],
    floorMs: 3000,
    // A bot's own turns and handoff cards change nothing listed here.
    matches: (event) =>
      event.type !== 'botsChanged' ||
      !event.kinds ||
      event.kinds.some(
        (kind) => !['status', 'chats', 'workers', 'threads', 'requests'].includes(kind)
      )
  }
})

const listings = (
  results: readonly {
    data?: BotListing
    dataUpdatedAt: number
    fetchStatus: 'fetching' | 'paused' | 'idle'
    isSuccess: boolean
    isError: boolean
    isStale: boolean
    isFetchedAfterMount: boolean
  }[]
) => {
  let nextRefreshAt = Infinity
  for (const result of results) {
    const delay = result.data?.needsYouChangeInMs
    if (result.isSuccess && result.fetchStatus === 'idle' && delay !== undefined) {
      nextRefreshAt = Math.min(nextRefreshAt, result.dataUpdatedAt + Math.max(delay, 0) + 1000)
    }
  }
  const dueIndexes =
    nextRefreshAt < Infinity
      ? results
          .flatMap((result, index) => {
            const delay = result.data?.needsYouChangeInMs
            if (!result.isSuccess || result.fetchStatus !== 'idle' || delay === undefined) {
              return []
            }
            return result.dataUpdatedAt + Math.max(delay, 0) + 1000 <= nextRefreshAt ? [index] : []
          })
          .join(',')
      : ''
  const answers = results.map(({ data, isSuccess, isFetchedAfterMount, isStale }) =>
    isSuccess && (isFetchedAfterMount || !isStale) ? data : undefined
  )
  return {
    answers,
    failed: results.map(({ isError }) => isError),
    allRead: answers.every((answer) => answer !== undefined),
    nextRefreshAt: nextRefreshAt < Infinity ? nextRefreshAt : null,
    dueIndexes
  }
}

/** The bots of the paired computer and of the servers it reaches, as something the launcher can talk to instead of an agent. */
export function useLauncherBots(args: {
  enabled: boolean
  draft: Pick<ReturnType<typeof useLauncherDraft>, 'botChoice' | 'setBotChoice' | 'status'>
  desktopCapabilities: readonly string[] | undefined
  /** The bots are on screen or being typed; otherwise one read an opening is enough. */
  browsing: boolean
  client: RpcClient | null
  hostId: string | undefined
  serverClients: ReadonlyMap<ExecutionHostId, RpcClient> | undefined
  hostLabelById: ReadonlyMap<ExecutionHostId, string> | undefined
  /** The paired computer's workspaces, which date its bots' last activity. */
  rows: readonly Pick<Worktree, 'worktreeId' | 'lastActivityAt'>[] | undefined
}) {
  const { enabled, hostId, serverClients, hostLabelById, rows } = args
  const peerRoutes = useWorkspacePeerRouteSupport()
  const bindPeer =
    args.desktopCapabilities?.includes(MOBILE_RELAY_PEER_BINDING_RUNTIME_CAPABILITY) === true
  const inputs = useMemo(() => {
    const servers: ExecutionHostId[] = [LOCAL_EXECUTION_HOST_ID, ...(serverClients?.keys() ?? [])]
    return servers.map((server: ExecutionHostId) => ({
      server,
      bindPeer: server !== LOCAL_EXECUTION_HOST_ID && bindPeer
    }))
  }, [serverClients, bindPeer])
  const { botChoice, setBotChoice, status } = args.draft
  const picked = useMemo(
    () => (enabled && status === 'loaded' ? readBotChoice(botChoice) : null),
    [botChoice, enabled, status]
  )
  const serversKey = [hostId, bindPeer, ...inputs.map(({ server }) => server)].join('\n')
  const [readServers, setReadServers] = useState<string | null>(null)
  const reads = args.browsing || picked !== null || readServers !== serversKey
  const queryClient = useQueryClient()
  const { answers, failed, allRead, nextRefreshAt, dueIndexes } = useHostQueries(
    launcherBotsQuery,
    { hostId: hostId ?? '', client: enabled && hostId && reads ? args.client : null },
    HOST_LIST_TARGET,
    inputs,
    listings
  )
  useEffect(() => {
    if (!enabled || !hostId || !reads || nextRefreshAt === null || !dueIndexes) {
      return
    }
    const wait = Math.max(0, Math.min(nextRefreshAt - Date.now(), 2 ** 31 - 1))
    const timer = setTimeout(() => {
      for (const raw of dueIndexes.split(',')) {
        const input = inputs[Number(raw)]
        if (input) {
          void queryClient.invalidateQueries({
            queryKey: hostQueryKey(hostId, launcherBotsQuery.family, HOST_LIST_TARGET, input),
            exact: true
          })
        }
      }
    }, wait)
    return () => clearTimeout(timer)
  }, [dueIndexes, enabled, hostId, inputs, nextRefreshAt, queryClient, reads])
  useEffect(() => {
    if (enabled && args.client && allRead) {
      setReadServers(serversKey)
    }
  }, [allRead, args.client, enabled, serversKey])
  // What this page already listed shows while the first read is out.
  const held = useListedHostBots(enabled && hostId ? hostBotsKey(hostId) : null)
  const { bots, answered } = useMemo(() => {
    const own: BotListing | null | undefined =
      answers[0] ?? (held && { enabled: true, bots: held, needsYou: {} })
    const answered = new Set<string>()
    if (!enabled || !hostId) {
      return { bots: [], answered }
    }
    const activity = new Map(rows?.map((row) => [row.worktreeId, row.lastActivityAt ?? 0]))
    const ranked = inputs.flatMap(({ server }, index) => {
      const listing = index === 0 ? own : answers[index]
      const hostKey = hostBotsKey(hostId, server)
      if (listing && (index === 0 || answers[0])) {
        answered.add(hostKey)
      }
      // The computer's Bots switch covers its servers too, as on Home.
      return listing?.enabled &&
        (!listing.peer || peerRoutes) &&
        (index === 0 || answers[0]?.enabled === true)
        ? listing.bots.map((bot) => ({
            bot: {
              key: JSON.stringify([hostKey, listing.peer, bot.id]),
              expectedPeerFingerprint: listing.peer,
              name: bot.name,
              bot,
              hostKey,
              executionHost: server,
              computer: index === 0 ? undefined : (hostLabelById?.get(server) ?? server)
            } satisfies LauncherBot,
            asks: (listing.needsYou[bot.id] ?? 0) > 0,
            at: index === 0 ? (activity.get(botHomeWorktreeId(bot)) ?? 0) : 0
          }))
        : []
    })
    // As Home: what needs you, then the latest; paused ones can still be written to, after those that work.
    ranked.sort(
      (a, b) =>
        Number(a.bot.bot.paused) - Number(b.bot.bot.paused) ||
        Number(b.asks) - Number(a.asks) ||
        b.at - a.at
    )
    return { bots: ranked.map(({ bot }): LauncherBot => bot), answered }
  }, [answers, peerRoutes, enabled, held, hostId, hostLabelById, inputs, rows])
  const bot = picked ? (bots.find(({ key }) => key === picked.key) ?? null) : null
  const server = picked
    ? inputs.findIndex((input) => hostBotsKey(hostId ?? '', input.server) === picked.hostKey)
    : -1
  // Keep the recipient until an explicit replacement, even if its computer stopped listing it.
  const awaiting = picked !== null && !bot
  const missing = awaiting && (answers[0]?.enabled === false || answered.has(picked.hostKey))
  return {
    bots,
    bot,
    recipient: bot ?? picked,
    awaiting,
    away:
      awaiting && !missing && (failed[0] || (server < 0 ? Boolean(answers[0]) : failed[server])),
    pickedKey: picked?.key ?? null,
    /** The picked bot was removed. */
    missing,
    pick: (key: string | null) => {
      const next = bots.find((bot) => bot.key === key) ?? null
      // A form without bots says nothing about the last one.
      if (enabled) {
        setBotChoice(
          next
            ? JSON.stringify({
                key: next.key,
                hostKey: next.hostKey,
                name: next.name,
                computer: next.computer
              } satisfies LauncherBotChoice)
            : ''
        )
      }
    }
  }
}

export function launcherBotClient(desktopClient: RpcClient, bot: LauncherBot): RpcClient {
  if (bot.executionHost === LOCAL_EXECUTION_HOST_ID) {
    return desktopClient
  }
  const scoped = scopeRpcClientToExecutionHost(desktopClient, bot.executionHost)
  return bot.expectedPeerFingerprint
    ? peerBoundRpcClient(scoped, bot.expectedPeerFingerprint)
    : scoped
}

/** Opens a new chat with the bot and says what was typed. */
export async function startLauncherBotChat(args: {
  queryClient: QueryClient
  desktopClient: RpcClient
  hostId: string
  bot: LauncherBot
  newChatId?: string
  /** Called if a deleted or already-used reserved chat is replaced with a fresh id. */
  onNewChatId?: (id: string) => void
  text: string
  photos: LauncherPhotos
}): Promise<LauncherThreadStart> {
  const { desktopClient, hostId, photos } = args
  const { bot, executionHost } = args.bot
  if (executionHost !== LOCAL_EXECUTION_HOST_ID) {
    // A server can't check the desktop's switch, which may have changed since the pick.
    const desktop = await readHostQueryLive(
      args.queryClient,
      launcherBotsQuery,
      { hostId, client: desktopClient },
      HOST_LIST_TARGET,
      { server: LOCAL_EXECUTION_HOST_ID, bindPeer: false },
      { replace: true }
    ).catch(() => null)
    if (!desktop?.enabled) {
      return {
        kind: 'failed',
        uncertain: false,
        message: !desktop
          ? translate('projectAdmission.hostUnavailable', 'That computer isn’t reachable')
          : translate(
              'newWorkspace.launcher.botGone',
              'That bot is no longer available. Choose who should do this.'
            )
      }
    }
  }
  const client = launcherBotClient(desktopClient, args.bot)
  const text = args.text.trim()
  const startChat = async (newChatId?: string): Promise<string | LauncherThreadStart> => {
    try {
      const reply = await botSessionStart.request(
        client,
        {
          botId: bot.id,
          ...(newChatId ? { newChatId } : {})
        },
        { failWhenDisconnected: true }
      )
      return botSessionStart.interpret(reply).sessionId
    } catch (error) {
      return lostReplyOrFailure(
        error,
        translate(
          'session.chatForkFeedback.mayHaveOpened',
          '{{agentName}} may have opened. Reconnect and check open tabs on the host before retrying.',
          { agentName: bot.name }
        )
      )
    }
  }
  let started = await startChat(
    text ? (args.newChatId ?? structuredSessionOperationId()) : undefined
  )
  if (typeof started !== 'string') {
    return started
  }
  let sessionId = started
  let sent: FirstMessageOutcome = text
    ? await sendFirstMessage(client, sessionId, text, photos)
    : { kind: 'sent' }
  // An older host can hand back a deleted or already-used reserved chat on retry; start one fresh chat.
  if (sent.kind === 'rejected' && sent.retryWithFreshChat) {
    const freshId = structuredSessionOperationId()
    args.onNewChatId?.(freshId)
    started = await startChat(freshId)
    if (typeof started !== 'string') {
      return started
    }
    sessionId = started
    sent = await sendFirstMessage(client, sessionId, text, photos)
  }
  if (sent.kind === 'rejected') {
    return { kind: 'failed', uncertain: false, message: sent.message }
  }
  const worktreeId = botHomeWorktreeId(bot)
  const chatTabId = agentSessionRowId(sessionId, undefined)
  const problem = sent.kind === 'unconfirmed' ? sent.message : null
  // Only an unconfirmed send to a live chat moves its text there; photos stay in the launcher.
  const handedOver =
    problem === null ||
    (photos.paths.length === 0 &&
      (await seedLauncherChatDraft(hostId, worktreeId, chatTabId, text)))
  return {
    kind: 'started',
    promptSent: handedOver,
    thread: {
      worktreeId,
      name: bot.name,
      expectedPeerFingerprint: args.bot.expectedPeerFingerprint,
      paneKey: chatPaneKey(sessionId),
      ...(problem
        ? {
            warning: handedOver
              ? problem
              : [
                  translate(
                    'newWorkspace.launcher.draftKept',
                    'Reopen New workspace to find your draft.'
                  ),
                  problem
                ].join(' ')
          }
        : {})
    }
  }
}

type FirstMessageOutcome =
  | { kind: 'sent' }
  | { kind: 'unconfirmed'; message: string }
  | { kind: 'rejected'; message: string; retryWithFreshChat?: true }

function isMissingChatRefusal(error: unknown): boolean {
  const refusal = readAgentSessionErrorRefusal(error)
  return (
    refusal?.code === 'agent_session_identity_required' &&
    (!refusal.details?.reason || refusal.details.reason === 'recordMissing')
  )
}

function hasExistingChatActivity(page: AgentSessionHistoryPage): boolean {
  return (
    page.items.length > 0 ||
    page.hasOlder ||
    page.submissions.length > 0 ||
    (page.queuedMessages?.length ?? 0) > 0 ||
    Boolean(page.working || page.latestTurn)
  )
}

async function sendFirstMessage(
  client: RpcClient,
  sessionId: string,
  text: string,
  photos: LauncherPhotos
): Promise<FirstMessageOutcome> {
  let problem = agentPromptNotSentMessage()
  try {
    const asImages =
      photos.paths.length > 0 &&
      (await callAgentSession(client, 'agentSession.options', { sessionId }).then(
        ({ acceptsImages }) => acceptsImages === true,
        () => false
      ))
    const history = await callAgentSession(client, 'agentSession.history', {
      sessionId,
      direction: 'tail',
      limit: 1
    })
    const fence = history.page.fence ?? (history.ok ? undefined : history.fence)
    if (typeof fence !== 'number') {
      return { kind: 'rejected', message: problem }
    }
    if (hasExistingChatActivity(history.page)) {
      return { kind: 'rejected', message: problem, retryWithFreshChat: true }
    }
    const outcome = await sendMobileStructuredAgentSessionMessage({
      client,
      sessionId,
      expectedRuntimeFence: fence,
      text: asImages ? photos.text() : text,
      attachments: asImages ? photos.paths.map((path) => ({ path, previewUri: '' })) : [],
      clientMessageId: structuredSessionOperationId(),
      onError: (message) => {
        problem = message
      }
    })
    if (outcome === 'unknown') {
      return {
        kind: 'unconfirmed',
        message: translate(
          'session.writeNotice.sendOutcomeLost',
          "Orca couldn't confirm your message reached the agent. Check the chat, then send it again if needed."
        )
      }
    }
    return outcome === 'rejected' ? { kind: 'rejected', message: problem } : { kind: 'sent' }
  } catch (error) {
    return {
      kind: 'rejected',
      message: problem,
      ...(isMissingChatRefusal(error) ? { retryWithFreshChat: true as const } : {})
    }
  }
}
