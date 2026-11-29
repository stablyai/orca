import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { runtimeConversationHost } from '../external-conversations/external-conversation-runtime-host'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { settleDingTalkMessage, type DingTalkInbox, type DingTalkState } from './dingtalk-inbox'
import type { DingTalkOpenApi } from './dingtalk-openapi'
import { sendDingTalkReplies } from './dingtalk-replies'

const RETRY_MS = 5_000
const RETRYABLE_REFUSALS = new Set([
  'bot_paused',
  'chat_gone',
  'agent_not_reachable',
  'delivery_backlog_full',
  'connectors_disabled'
])

export class DingTalkDelivery {
  private running: Promise<void> | undefined
  private again = false
  private retry: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly options: {
      runtime: OrcaRuntimeService
      inbox: DingTalkInbox
      id: string
      api: DingTalkOpenApi
      signal: AbortSignal
      watch: (seam: ExternalConversationSeam) => void
      changed: () => void
    }
  ) {}

  wake(): void {
    if (this.options.signal.aborted) {
      return
    }
    if (this.running) {
      this.again = true
      return
    }
    clearTimeout(this.retry)
    this.again = false
    this.running = this.drain()
      .catch(() => this.retryLater())
      .finally(() => {
        this.running = undefined
        if (this.again) {
          this.wake()
        }
      })
  }

  async stopped(): Promise<void> {
    clearTimeout(this.retry)
    await this.running
  }

  private retryLater(): void {
    clearTimeout(this.retry)
    if (!this.options.signal.aborted) {
      this.retry = setTimeout(() => this.wake(), RETRY_MS)
      this.retry.unref()
    }
  }

  private async drain(): Promise<void> {
    const { runtime, inbox, id, signal, watch } = this.options
    const state = await inbox.read()
    if (state?.connectionId !== id || !state.owner || signal.aborted) {
      return
    }
    if (!runtime.bots.enabled()) {
      this.retryLater()
      return
    }
    const bot = runtime.bots.list().find(({ id: botId }) => botId === state.botId)
    if (!bot) {
      return
    }
    await runtime.ensureStructuredAgentSessionHost()
    const seam = runtime.getExternalConversationSeam()
    if (!seam || signal.aborted) {
      this.retryLater()
      return
    }
    watch(seam)
    const host = runtimeConversationHost(runtime)
    const conversation = { source: 'dingtalk', externalId: id } as const
    const account = `dingtalk:${id}`
    for (const message of state.pending) {
      signal.throwIfAborted()
      const { initial } = await seam.start(host, conversation, message.id, {
        agent: bot.agent,
        target: { kind: 'bot', botId: bot.id },
        prompt: message.text,
        asker: {
          userId: id,
          role: 'owner',
          place: { kind: 'direct_message', id },
          text: message.text,
          context: []
        },
        reply: { account },
        storedImages: [],
        transportSignal: signal
      })
      if (initial.outcome === 'refused' && RETRYABLE_REFUSALS.has(initial.reason)) {
        this.retryLater()
        break
      }
      await this.update((current) => settleDingTalkMessage(current, message.id))
    }
    const journal = getStructuredAgentSessionHost()?.deps.store.connectorReplies()
    if (journal) {
      await sendDingTalkReplies(this.options, state.owner.staffId, journal, account)
    }
  }

  private update(change: (state: DingTalkState) => DingTalkState): Promise<DingTalkState | null> {
    const { inbox, id } = this.options
    return inbox.change((state) => (state?.connectionId === id ? change(state) : state))
  }
}
