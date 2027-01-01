import { messagesAccounts, openMessages } from './imessage-permissions'
import { createIMessageSetup } from './imessage-setup'
import type {
  IMessageAction,
  IMessageManagement
} from '#shared/rpc-contract/bots-connector-setup-params'
import type { IMessageSetupView } from '#shared/connector-imessage-contract'
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import type { ConnectorHostOptions } from '../connector-cloud/connector-host-install'
import { runtimeConversationHost } from '../external-conversations/external-conversation-runtime-host'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OutboundFileItem } from '../local-connectors/outbound-files'
import { createIMessageSession } from './imessage-session'
import { imessageConnectorOn } from './imessage-switch'
import type { Probe, Setup, Transport } from './imessage-transport'
import { createIMessageWorkerQueue as worker } from './imessage-worker-queue'

export function installIMessageHost(options: ConnectorHostOptions) {
  const { runtime, store, userDataPath, isFenced } = options
  let queue: ReturnType<typeof worker> | undefined
  let bridge: ReturnType<typeof createIMessageSession> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  let opening:
    | { botId?: string; identified: Promise<void>; cancel: () => void; done: Promise<void> }
    | undefined
  let disconnected = true
  let connectedId: string | undefined
  let connectedGeneration: string | undefined
  const enabled = () => !stopped && !isFenced() && imessageConnectorOn()
  const call: Transport = async (command) => {
    if (!enabled() || !queue) {
      throw new Error('IMESSAGE_UNAVAILABLE')
    }
    const timeout = command.kind === 'reply' && command.reply.file ? 100_000 : 20_000
    const result = await queue.dispatch((id) => ({ id, command }), timeout)
    if (result.error) {
      throw new Error(result.error)
    }
    if (command.kind === 'disconnect') {
      disconnected = true
    }
    return result
  }
  function release() {
    clearTimeout(timer)
    bridge?.stop()
    bridge = undefined
    connectedId = undefined
    connectedGeneration = undefined
    const retiring = queue
    queue = undefined
    retiring?.dispose()
    return retiring
  }
  async function disconnect() {
    const previousBotId = connectedId ?? opening?.botId
    const current = bridge
    if (!current) {
      opening?.cancel()
      await opening?.done
      if (!disconnected) {
        throw new Error('IMESSAGE_UNAVAILABLE')
      }
      return
    }
    clearTimeout(timer)
    bridge = undefined
    try {
      await current.disconnect()
    } finally {
      release()
      if (previousBotId) {
        void runtime.parts.bots.records.syncExternalReach(previousBotId, {}).catch(() => undefined)
      }
    }
  }
  async function poll() {
    const current = bridge
    if (!current) {
      return
    }
    if (!enabled()) {
      release()
      return
    }
    try {
      await current.poll()
    } catch (error) {
      if (
        error instanceof Error &&
        ['unavailable', 'IMESSAGE_UNAVAILABLE', 'locked'].includes(error.message)
      ) {
        console.warn('[imessage] stopping connector', error.message)
        if (current === bridge) {
          release()
        }
        return
      }
    }
    if (current === bridge) {
      timer = setTimeout(() => void poll(), 2000)
      timer.unref()
    }
  }
  async function open(setup?: Setup) {
    if (!enabled() || opening || queue) {
      throw new Error('IMESSAGE_UNAVAILABLE')
    }
    const cancellation = Promise.withResolvers<void>()
    const identified = Promise.withResolvers<void>()
    const finished = Promise.withResolvers<void>()
    let rollback: string | undefined
    let cancelled = false
    opening = {
      botId: setup?.botId,
      cancel() {
        cancelled = true
        cancellation.resolve()
      },
      identified: identified.promise,
      done: finished.promise
    }
    try {
      if (!setup) {
        await access(join(userDataPath, 'imessage', 'state.sqlite'))
        disconnected = false
      }
      if (!enabled()) {
        return
      }
      queue = worker(userDataPath)
      const { binding } = await call({ kind: 'open', setup })
      disconnected = !binding
      if (!binding || !enabled()) {
        return
      }
      opening.botId = binding.botId
      identified.resolve()
      rollback = binding.generation
      const removed = () => cancelled || !store.getBots().some((bot) => bot.id === binding.botId)
      if (!removed()) {
        await Promise.race([
          runtime.parts.chatHost.ensureStructuredAgentSessionHost(),
          cancellation.promise
        ])
      }
      cancelled = removed()
      const seam = !cancelled && enabled() && runtime.parts.bots.getExternalConversationSeam()
      if (!seam) {
        return
      }
      connectedId = binding.botId
      connectedGeneration = binding.generation
      bridge = createIMessageSession(binding, {
        accounts: messagesAccounts,
        openMessages,
        changed: () => runtime.parts.bots.notifyBotsChanged({ kinds: ['settings'] }),
        readable: async () => {
          try {
            await probe({ kind: 'probe' })
            return true
          } catch (error) {
            if (error instanceof Error && error.message === 'busy') {
              throw error
            }
            return false
          }
        },
        seam,
        call,
        now: Date.now,
        host: () => runtimeConversationHost(runtime),
        bot: () =>
          enabled() && runtime.parts.bots.records.enabled()
            ? store.getBots().find((b) => b.id === binding.botId)
            : undefined,
        journal: () => getStructuredAgentSessionHost()?.deps.store.connectorReplies() ?? null
      })
      runtime.parts.bots.notifyBotsChanged({ kinds: ['settings'] })
      if (setup) {
        void runtime.parts.bots.records
          .syncExternalReach(binding.botId, { gained: 'connector' })
          .catch(() => undefined)
      }
      void poll()
      rollback = undefined
      return binding
    } finally {
      identified.resolve()
      try {
        if (rollback && (setup || cancelled)) {
          await call({ kind: 'disconnect', generation: rollback })
        }
      } finally {
        try {
          if (!bridge) {
            await release()?.retired()
          }
        } finally {
          opening = undefined
          finished.resolve()
        }
      }
    }
  }
  let checks: ReturnType<typeof worker> | undefined
  async function probe(command: Probe) {
    if (!enabled()) {
      throw new Error('IMESSAGE_UNAVAILABLE')
    }
    const reader = queue ?? (checks ??= worker(userDataPath, 10_000))
    const { evidence, error } = await reader.dispatch((id) => ({ id, command }), 10000)
    if (!evidence) {
      throw new Error(error ?? 'IMESSAGE_UNAVAILABLE')
    }
    return evidence
  }
  const setup = createIMessageSetup({
    now: Date.now,
    accounts: messagesAccounts,
    open: async (target) => {
      if (!store.getBots().some((b) => b.id === target.botId) || !(await open(target))) {
        throw new Error('IMESSAGE_UNAVAILABLE')
      }
    },
    probe
  })
  const unwatch = runtime.parts.bots.onBotsWritten(() => {
    const id = connectedId ?? opening?.botId
    if (id && !store.getBots().some((bot) => bot.id === id)) {
      void disconnect().catch(() => {})
    }
  })
  const restored = open().catch(() => {})
  return {
    async card() {
      await restored
      return enabled() ? (bridge?.state(store.getSettings().machineName ?? '') ?? null) : null
    },
    async manage(action: IMessageManagement) {
      await restored
      const current = bridge
      if (!enabled() || !current || connectedId !== action.botId) {
        throw new Error('IMESSAGE_UNAVAILABLE')
      }
      const result = await current.manage(action)
      if (action.operation === 'remove' && bridge === current) {
        const previousBotId = connectedId
        release()
        runtime.parts.bots.notifyBotsChanged({ kinds: ['settings'] })
        if (previousBotId) {
          void runtime.parts.bots.records
            .syncExternalReach(previousBotId, {})
            .catch(() => undefined)
        }
      }
      return result
    },
    async setup(action: IMessageAction): Promise<IMessageSetupView> {
      if (!enabled() || !store.getBots().some((b) => b.id === action.botId)) {
        throw new Error('IMESSAGE_UNAVAILABLE')
      }
      if (opening && !opening.botId) {
        await (action.action === 'disconnect' ? opening.identified : restored)
      }
      const id = connectedId ?? opening?.botId
      if (id && id !== action.botId) {
        return { step: 'in-use' }
      }
      if (action.action === 'disconnect') {
        const expired = setup(action)
        await disconnect()
        return expired
      }
      if (connectedId) {
        return { step: 'connected' }
      }
      return setup(action)
    },
    connectedBotId(): string | null {
      return enabled() && bridge ? (connectedId ?? null) : null
    },
    async ownerPlace(botId: string) {
      await restored
      return enabled() && bridge && connectedId === botId && connectedGeneration
        ? {
            source: 'imessage' as const,
            externalId: `imessage:${connectedGeneration}`,
            label: 'your iMessage chat',
            lastUsedAt: 0
          }
        : null
    },
    repliesFilled() {
      void bridge?.drain().catch(() => undefined)
    },
    bridge: {
      sendFiles: async (id: string, replyId: string, files: readonly OutboundFileItem[]) => {
        await restored
        const active = enabled() ? bridge : undefined
        await active?.ready()
        const sent = active?.bridge()?.sendFiles(id, replyId, files)
        return sent ?? { sent: 0, failed: 'unreachable' as const }
      }
    },
    disconnect,

    stop() {
      stopped = true
      checks?.dispose()
      unwatch()
      release()
    }
  }
}

export type IMessageHost = ReturnType<typeof installIMessageHost>
