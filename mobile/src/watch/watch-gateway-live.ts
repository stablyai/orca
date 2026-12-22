import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { isRpcDeliveryUnknown } from '../transport/rpc/rpc-delivery-ambiguity'
import { isLogicalClientCutoverError } from '../transport/connection/logical-client-cutover-error'
import { mobileStructuredSessionStatusFeed } from '../session/native-chat/agent-session/mobile-structured-session-status-feed'
import type {
  WatchFeedItem,
  WatchHost,
  WatchReply,
  WatchSnapshot,
  WatchUsage
} from './watch-contract'
import { startWatchHostActivity, type WatchHostActivity } from './watch-host-activity'
import { agentPromptRespond } from './watch-agent-prompt-operations'
import { createWatchConnectingTracker, subscribeWatchCommands } from './watch-gateway-availability'
import { createWatchGatewayController, type WatchGatewayHandlers } from './watch-gateway'
import type { WatchStoredPrompt, WatchWorktreeRow } from './watch-host-snapshot-read'
import {
  commitWatchHostRefresh,
  pushWatchFeed,
  startWatchPromptDelivery,
  watchLiveSources
} from './watch-host-refresh'
import {
  preserveWatchChatAliases,
  rememberWatchChatSession,
  resolveWatchChat,
  sendWatchChatReply
} from './watch-chat-reply'
import { sendWatchTerminalText } from './watch-terminal-send'
import { boundWatchThreadPage, readWatchThreadHistory } from './watch-thread-history'
import { sendWatchItemReply } from './watch-item-reply'
import { controlWatchAgent } from './watch-agent-control'

export type WatchLiveHost = WatchHost & { client?: RpcClient }

export function startWatchGateway(options: {
  now?: () => number
  connectingTimeoutMs?: number
  push: (snapshot: WatchSnapshot) => void
  sendReply: (replyToken: string, reply: WatchReply) => void
  subscribeCommands: (
    onCommand: (event: { replyToken: string; command: unknown }) => void
  ) => () => void
  openSession: WatchGatewayHandlers['openSession']
}) {
  const now = options.now ?? Date.now
  const hosts = new Map<string, WatchLiveHost>()
  const rows = new Map<string, WatchWorktreeRow[]>()
  const prompts = new Map<string, WatchStoredPrompt[]>()
  let feed: WatchFeedItem[] = []
  const activity = new Map<string, WatchHostActivity>()
  const usage = new Map<string, WatchUsage[]>()
  const stops = new Map<string, () => void>()
  const watchGeneration = new Map<string, number>()
  const answeredPrompts = new Set<string>()
  const worktreesReady = new Set<string>()
  let controller: ReturnType<typeof createWatchGatewayController>
  const connecting = createWatchConnectingTracker({
    timeoutMs: options.connectingTimeoutMs,
    onExpire: () => controller.publish()
  })

  controller = createWatchGatewayController({
    now,
    hosts: () => connecting.hostsOf(hosts.values()),
    sources: () =>
      watchLiveSources({
        activity: activity.values(),
        hosts: hosts.values(),
        rows,
        prompts,
        feed,
        usage: usage.values()
      }),
    hostLoaded: (hostId, kind) => (kind === 'item' ? activity.has(hostId) : rows.has(hostId)),
    schedule: (delayMs, run) => {
      const timer = setTimeout(run, delayMs)
      return () => clearTimeout(timer)
    },
    push: options.push,
    openSession: options.openSession,
    async controlAgent(target, action) {
      const client = hosts.get(target.hostId)?.client
      return client ? controlWatchAgent(client, target, action) : { outcome: 'unavailable' }
    },
    async readHistory(target, before) {
      const client = hosts.get(target.hostId)?.client
      if (!client) {
        return null
      }
      const chat = before
        ? { kind: 'live' as const, sessionId: target.id }
        : await resolveWatchChat(client, target)
      if (chat.kind !== 'live' || hosts.get(target.hostId)?.client !== client) {
        return null
      }
      const { sessionId: id } = chat
      rememberWatchChatSession(activity.get(target.hostId)?.chats, target, id)
      const history = await readWatchThreadHistory(client, { ...target, id }, before)
      return history && hosts.get(target.hostId)?.client === client
        ? boundWatchThreadPage(history)
        : null
    },
    async sendItem({ hostId, id }, text, requestId, suggested) {
      const client = hosts.get(hostId)?.client
      return client
        ? sendWatchItemReply(client, id, text, requestId, suggested)
        : { outcome: 'unavailable' }
    },
    async respond(hostId, input) {
      const client = hosts.get(hostId)?.client
      if (!client) {
        return { ok: false, reason: 'unavailable' }
      }
      try {
        const response = await agentPromptRespond.request(client, input, {
          timeoutMs: 17_000,
          budgetSpansConnect: true
        })
        const result = agentPromptRespond.interpret(response)
        const cached = prompts.get(hostId)
        if (result?.ok && cached && hosts.get(hostId)?.client === client) {
          answeredPrompts.add(`${hostId}\0${input.promptId}`)
          prompts.set(
            hostId,
            cached.filter((prompt) => prompt.promptId !== input.promptId)
          )
        }
        return result ?? { ok: false, reason: 'unavailable' }
      } catch (error) {
        return {
          ok: false,
          reason:
            isRpcDeliveryUnknown(error) || isLogicalClientCutoverError(error)
              ? 'unknown'
              : 'unavailable'
        }
      }
    },
    async sendChat(target, text) {
      const client = hosts.get(target.hostId)?.client
      if (!client) {
        return { outcome: 'unavailable' }
      }
      return sendWatchChatReply(client, target, text, (sessionId) => {
        if (hosts.get(target.hostId)?.client === client) {
          rememberWatchChatSession(activity.get(target.hostId)?.chats, target, sessionId)
        }
      })
    },
    async sendTerminal(hostId, target, text) {
      const client = hosts.get(hostId)?.client
      if (!client || !target.workspaceId) {
        return { outcome: 'unavailable' }
      }
      return sendWatchTerminalText({
        client,
        worktreeId: target.workspaceId,
        paneKey: target.paneKey,
        text
      })
    }
  })

  const promptDelivery = startWatchPromptDelivery(hosts, worktreesReady, (command) =>
    controller.handleCommand(command)
  )

  function watchHost(host: WatchHost & { client: RpcClient }): () => void {
    let stopped = false
    let refreshQueued = false
    let refreshing = false
    const generation = (watchGeneration.get(host.hostId) ?? 0) + 1
    watchGeneration.set(host.hostId, generation)
    const currentWatch = () => watchGeneration.get(host.hostId) === generation
    const pump = () => {
      if (stopped || refreshing) {
        refreshQueued = !stopped
        return
      }
      refreshing = true
      void commitWatchHostRefresh({
        hostId: host.hostId,
        client: host.client,
        generation,
        generations: watchGeneration,
        currentClient: () => hosts.get(host.hostId)?.client,
        rows,
        prompts,
        answered: answeredPrompts,
        publish: () => controller.publish(),
        worktreesReady,
        flushPrompts: () => promptDelivery.flush()
      }).finally(() => {
        refreshing = false
        if (refreshQueued && !stopped) {
          refreshQueued = false
          pump()
        }
      })
    }
    const status = mobileStructuredSessionStatusFeed(host.client)
    const stopStatus = status.subscribe(() => {
      if (stopped) {
        return
      }
      controller.publish()
      pump()
    })
    const stopNotes = host.client.subscribe(
      'notifications.subscribe',
      { includeDesktopSuppressed: true },
      (data) => {
        if (stopped) {
          return
        }
        if (pushWatchFeed(feed, host.hostId, data, now())) {
          controller.publish()
        }
        pump()
      }
    )
    const poll = setInterval(pump, 5_000)
    const stopActivity = startWatchHostActivity({
      client: host.client,
      hostId: host.hostId,
      now,
      onActivity: (next) => {
        if (!currentWatch()) {
          return
        }
        next.chats = preserveWatchChatAliases(next.chats, activity.get(host.hostId)?.chats)
        activity.set(host.hostId, next)
        controller.publish()
      },
      onUsage: (next) => {
        if (!currentWatch()) {
          return
        }
        usage.set(host.hostId, next)
        controller.publish()
      }
    })
    pump()
    return () => {
      stopped = true
      clearInterval(poll)
      stopActivity()
      stopStatus()
      stopNotes()
    }
  }

  const stopCommands = subscribeWatchCommands(options, controller.handleCommand)

  function clearHostState(hostId: string) {
    stops.get(hostId)?.()
    stops.delete(hostId)
    rows.delete(hostId)
    prompts.delete(hostId)
    usage.delete(hostId)
    activity.delete(hostId)
    worktreesReady.delete(hostId)
  }

  return {
    setHosts(next: readonly WatchLiveHost[]) {
      connecting.sync(next)
      const seen = new Set<string>()
      for (const host of next) {
        seen.add(host.hostId)
        const previous = hosts.get(host.hostId)
        hosts.set(host.hostId, host)
        if (previous?.client !== host.client) {
          clearHostState(host.hostId)
          if (host.client) {
            stops.set(host.hostId, watchHost({ ...host, client: host.client }))
          }
        } else if (previous?.connection !== host.connection || previous?.name !== host.name) {
          controller.publish()
        }
      }
      for (const hostId of hosts.keys()) {
        if (!seen.has(hostId)) {
          clearHostState(hostId)
          hosts.delete(hostId)
          feed = feed.filter((item) => item.hostId !== hostId)
        }
      }
      controller.publish()
      promptDelivery.flush()
    },
    handleNotification: promptDelivery.accept,
    stop() {
      hosts.clear()
      connecting.stop()
      stopCommands()
      for (const stop of stops.values()) {
        stop()
      }
      stops.clear()
      controller.stop()
    }
  }
}
