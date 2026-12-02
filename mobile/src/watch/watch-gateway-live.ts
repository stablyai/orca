import type { RpcClient } from '../transport/rpc/rpc-client-contract'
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
import { createWatchGatewayController, type WatchGatewayController } from './watch-gateway'
import {
  assembleWatchSources,
  readWatchPrompts,
  readWatchWorktrees,
  watchFeedItemFromNotification,
  type WatchStoredPrompt,
  type WatchWorktreeRow
} from './watch-host-snapshot-read'
import { sendWatchStructuredChat } from './watch-structured-chat-send'
import { sendWatchTerminalText } from './watch-terminal-send'
import {
  readWatchPromptAction,
  watchPromptNotificationCommand,
  type WatchPromptResponseInput
} from './watch-prompt-actions'

export type WatchLiveHost = WatchHost & { client: RpcClient }

const FEED_MEMORY = 40

export function startWatchGateway(options: {
  now?: () => number
  push: (snapshot: WatchSnapshot) => void
  sendReply: (replyToken: string, reply: WatchReply) => void
  subscribeCommands: (
    onCommand: (event: { replyToken: string; command: unknown }) => void
  ) => () => void
  openSession: (target: {
    hostId: string
    kind: 'chat' | 'term'
    id: string
    workspaceId?: string
    paneKey?: string
  }) => void
}): {
  setHosts: (hosts: readonly WatchLiveHost[]) => void
  handleNotification: (response: WatchPromptResponseInput) => void
  stop: () => void
} {
  const now = options.now ?? Date.now
  const hosts = new Map<string, WatchLiveHost>()
  const rows = new Map<string, WatchWorktreeRow[]>()
  const prompts = new Map<string, WatchStoredPrompt[]>()
  let feed: WatchFeedItem[] = []
  const activity = new Map<string, WatchHostActivity>()
  const usage = new Map<string, WatchUsage[]>()
  const stops = new Map<string, () => void>()
  let gatewayStopped = false
  let controller: WatchGatewayController
  const pendingNotifications: WatchPromptResponseInput[] = []

  function sources() {
    const entries = [...activity.values()]
    return {
      ...assembleWatchSources({ hosts: hosts.values(), rows, prompts, feed }),
      bots: entries.flatMap((entry) => entry.bots),
      needsYou: entries.flatMap((entry) => entry.needsYou),
      usage: [...usage.values()].flat()
    }
  }

  controller = createWatchGatewayController({
    now,
    hosts: () =>
      [...hosts.values()].map(({ hostId, name, connection }) => ({ hostId, name, connection })),
    sources,
    schedule: (delayMs, run) => {
      const timer = setTimeout(run, delayMs)
      return () => clearTimeout(timer)
    },
    push: options.push,
    openSession: options.openSession,
    async respond(hostId, input) {
      const client = hosts.get(hostId)?.client
      if (!client) {
        return { ok: false, reason: 'unavailable' }
      }
      try {
        const response = await agentPromptRespond.request(client, input)
        return agentPromptRespond.interpret(response) ?? { ok: false, reason: 'unavailable' }
      } catch {
        return { ok: false, reason: 'unavailable' }
      }
    },
    async sendChat(hostId, sessionId, text) {
      const client = hosts.get(hostId)?.client
      if (!client) {
        return { outcome: 'unavailable' }
      }
      return sendWatchStructuredChat({ client, sessionId, text })
    },
    async sendTerminal(hostId, target, text) {
      const client = hosts.get(hostId)?.client
      if (!client || !target.workspaceId) {
        return false
      }
      return sendWatchTerminalText({
        client,
        worktreeId: target.workspaceId,
        paneKey: target.paneKey,
        text
      })
    }
  })

  function rememberFeed(hostId: string, data: unknown) {
    const item = watchFeedItemFromNotification(hostId, data, now())
    if (!item) {
      return
    }
    feed.push(item)
    if (feed.length > FEED_MEMORY) {
      feed.splice(0, feed.length - FEED_MEMORY)
    }
    controller.publish()
  }

  async function refreshHost(host: WatchLiveHost) {
    const [nextRows, nextPrompts] = await Promise.all([
      readWatchWorktrees(host.client),
      readWatchPrompts(host.client, host.hostId)
    ])
    if (gatewayStopped || hosts.get(host.hostId)?.client !== host.client) {
      return
    }
    rows.set(host.hostId, nextRows)
    prompts.set(host.hostId, nextPrompts)
    controller.publish()
  }

  function watchHost(host: WatchLiveHost): () => void {
    let stopped = false
    let refreshQueued = false
    let refreshing = false
    const pump = () => {
      if (stopped || refreshing) {
        refreshQueued = !stopped
        return
      }
      refreshing = true
      void refreshHost(host).finally(() => {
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
        rememberFeed(host.hostId, data)
        pump()
      }
    )
    const poll = setInterval(pump, 5_000)
    const stopActivity = startWatchHostActivity({
      client: host.client,
      hostId: host.hostId,
      now,
      onActivity: (next) => {
        activity.set(host.hostId, next)
        controller.publish()
      },
      onUsage: (next) => {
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

  const stopCommands = options.subscribeCommands((event) => {
    void controller.handleCommand(event.command).then(
      (reply) => options.sendReply(event.replyToken, reply),
      () =>
        options.sendReply(event.replyToken, {
          v: 1,
          id: 'invalid',
          ok: false,
          reason: 'unavailable'
        })
    )
  })

  async function deliverNotification(response: WatchPromptResponseInput): Promise<void> {
    const command = watchPromptNotificationCommand(response)
    if (!command) {
      return
    }
    const reply = await controller.handleCommand(command)
    if (!reply.ok) {
      // The notification is already consumed. A known-down host leaves the prompt open in the app.
      console.warn('[watch] prompt action was not delivered', reply.reason)
    }
  }

  function flushPendingNotifications(): void {
    const waiting: WatchPromptResponseInput[] = []
    for (const response of pendingNotifications) {
      const action = readWatchPromptAction(response)
      const state = action ? hosts.get(action.hostId)?.connection : undefined
      if (state === 'connected' || state === 'offline') {
        void deliverNotification(response)
      } else if (action) {
        waiting.push(response)
      }
    }
    pendingNotifications.length = 0
    pendingNotifications.push(...waiting)
  }

  return {
    setHosts(next) {
      if (gatewayStopped) {
        return
      }
      const seen = new Set<string>()
      for (const host of next) {
        seen.add(host.hostId)
        const previous = hosts.get(host.hostId)
        hosts.set(host.hostId, host)
        if (previous?.client !== host.client) {
          stops.get(host.hostId)?.()
          rows.delete(host.hostId)
          prompts.delete(host.hostId)
          activity.delete(host.hostId)
          usage.delete(host.hostId)
          stops.set(host.hostId, watchHost(host))
        } else if (previous.connection !== host.connection || previous.name !== host.name) {
          controller.publish()
        }
      }
      for (const hostId of hosts.keys()) {
        if (!seen.has(hostId)) {
          stops.get(hostId)?.()
          stops.delete(hostId)
          hosts.delete(hostId)
          rows.delete(hostId)
          prompts.delete(hostId)
          activity.delete(hostId)
          usage.delete(hostId)
          feed = feed.filter((item) => item.hostId !== hostId)
        }
      }
      controller.publish()
      flushPendingNotifications()
    },
    handleNotification(response) {
      const action = readWatchPromptAction(response)
      if (!action) {
        return
      }
      const state = hosts.get(action.hostId)?.connection
      if (state !== 'connected' && state !== 'offline') {
        const identifier = response.notification.request.identifier
        const index = pendingNotifications.findIndex(
          (item) => item.notification.request.identifier === identifier
        )
        if (index !== -1) {
          pendingNotifications[index] = response
        } else {
          pendingNotifications.push(response)
        }
        return
      }
      void deliverNotification(response)
    },
    stop() {
      gatewayStopped = true
      stopCommands()
      for (const stop of stops.values()) {
        stop()
      }
      stops.clear()
      controller.stop()
    }
  }
}
