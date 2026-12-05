import { FeishuPairing } from './feishu-pairing'
import type { FeishuLocalState } from '../../shared/bots/feishu-local'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { drainFeishuOutbox } from './feishu-outbox'
import type { FeishuInboundMessage, FeishuMessage } from './feishu-message'
import { feishuCliTransport } from './feishu-cli-transport'
import { feishuProblem } from './feishu-cli-status'
import { FeishuUploadPermissionError } from './feishu-transport'
import { openFeishuSdk } from './feishu-sdk'
import type { FeishuTransport } from './feishu-transport'
import { deliverFeishuInboxRow } from './feishu-delivery'
import type { Binding } from './feishu-binding'
import type { FeishuStore } from './feishu-store-ops'
import { feishuDmRefusal } from './feishu-policy'
import { feishuConnectionState, watchFeishuConversations } from './feishu-connection-state'
import { listenFeishuTransport } from './feishu-listen-retry'

/** One grant lifetime. Replacing or revoking a grant aborts its pending process and admission. */
export class FeishuConnection {
  private readonly controller = new AbortController()
  private readonly signal = this.controller.signal
  private phase: FeishuLocalState['status'] = 'connecting'
  private pairing?: FeishuPairing
  private work: Promise<void> | undefined
  private transport?: Promise<FeishuTransport>
  private consumer: Promise<void> | undefined
  private release?: () => void
  private retry?: NodeJS.Timeout
  private again = false
  private deliveryRetry: 'retrying' | 'upload-permission' | null = null
  constructor(
    private readonly runtime: OrcaRuntimeService,
    private readonly inbox: FeishuStore,
    private readonly scope: string,
    readonly binding: Binding
  ) {}

  private changed(): void {
    this.runtime.notifyBotsChanged({ botIds: [this.binding.bot], kinds: ['settings'] })
  }
  private setPhase(phase: FeishuLocalState['status']): void {
    if (phase !== this.phase) {
      this.phase = phase
      this.changed()
    }
  }
  start(secret: string | null, pair: boolean, awaitingPair = false): void {
    if (this.binding.profile === null && !secret) {
      this.setPhase('credentials-required')
      return
    }
    if (!pair && !this.binding.owner) {
      if (!awaitingPair) {
        this.setPhase('expired')
        return
      }
      this.setPhase('awaiting-pair')
    }

    if (pair) {
      this.pairing = new FeishuPairing(() => {
        this.setPhase('expired')
        void this.stop()
      })
    }
    this.watch()
    this.transport =
      this.binding.profile !== null
        ? Promise.resolve(feishuCliTransport(this.binding.app, this.binding.profile, this.signal))
        : openFeishuSdk(this.binding.app, secret!, this.signal, () => this.binding.group)
    this.consumer = this.listen(this.transport)
    this.wake()
  }
  /** Starts a fresh pairing challenge for a saved, unpaired connection. */
  startPairing(): boolean {
    if (this.signal.aborted || this.binding.owner || this.phase === 'expired') {
      return false
    }
    this.pairing?.close()
    this.pairing = new FeishuPairing(() => {
      this.pairing = undefined
      this.setPhase('awaiting-pair')
    })
    this.setPhase('pairing')
    return true
  }
  watch(): void {
    this.release?.()
    if (!this.signal.aborted) {
      this.release = watchFeishuConversations(this.runtime, this.binding, () => this.wake())
    }
  }
  state(): Promise<FeishuLocalState> {
    return feishuConnectionState(
      this.binding,
      this.inbox,
      this.phase,
      this.deliveryRetry,
      this.pairing?.text,
      Boolean(this.bot())
    )
  }
  private bot() {
    return (
      this.runtime.bots.enabled() &&
      this.runtime.bots.list().find((b) => b.id === this.binding.bot && !b.paused)
    )
  }
  async stop(): Promise<void> {
    this.controller.abort()
    this.pairing?.close()
    this.pairing = undefined
    this.release?.()
    clearTimeout(this.retry)
    await Promise.allSettled([this.consumer, this.work])
  }
  private listen(transport: Promise<FeishuTransport>): Promise<void> {
    return listenFeishuTransport(transport, this.signal, {
      connecting: () => this.setPhase('connecting'),
      ready: () => {
        this.setPhase(this.binding.owner ? 'listening' : this.pairing ? 'pairing' : 'awaiting-pair')
        this.wake()
      },
      retrying: () => this.setPhase('retrying'),
      failure: (error) =>
        this.setPhase(this.binding.profile !== null ? feishuProblem(error) : 'retrying'),
      message: (api, message) => this.receive(api, message)
    })
  }
  private async receive(api: FeishuTransport, m: FeishuInboundMessage): Promise<void> {
    if (!this.bot()) {
      return
    }
    const b = this.binding
    if ('refusal' in m) {
      if (b.owner) {
        await this.refuse(b, m.refusal)
      }
      return
    }
    if (b.owner) {
      if (m.chat_type === 'p2p') {
        const refusal = feishuDmRefusal(b, m)
        if (refusal) {
          await this.refuse(b, refusal)
          return
        }
      }
      if (await this.inbox.accept(b, m)) {
        this.wake()
      }
    } else if (
      m.chat_type === 'p2p' &&
      m.message_type === 'text' &&
      this.pairing?.matches(m.content)
    ) {
      await this.confirm(api, m, this.pairing)
    }
  }
  private async refuse(
    binding: Binding,
    refusal: { kind: 'dm' | 'group' | 'group-sender'; id: string }
  ): Promise<void> {
    if (await this.inbox.recordRefusal(binding.account, { ...refusal, at: Date.now() })) {
      this.changed()
    }
  }
  private async confirm(
    api: FeishuTransport,
    m: FeishuMessage,
    challenge: FeishuPairing
  ): Promise<void> {
    const result = await challenge.verify(
      api,
      m,
      () => !this.signal.aborted && !this.binding.owner && Boolean(this.bot()),
      () => this.inbox.pair(this.scope, this.binding, m)
    )
    if (this.signal.aborted) {
      return
    }
    if (result === 'rejected') {
      this.setPhase('verification-failed')
    }
    if (result === 'paired') {
      this.pairing = undefined
      this.binding.awaitingPair = false
      this.binding.owner = m.sender_id
      this.binding.chat = m.chat_id
      this.binding.pairedAt = Number(m.create_time)
      this.setPhase('listening')
      this.watch()
      this.wake()
    }
  }
  wake(): void {
    if (
      this.signal.aborted ||
      !this.transport ||
      !this.binding.owner ||
      !this.bot() ||
      this.retry
    ) {
      return
    }
    if (this.work) {
      this.again = true
      return
    }
    this.work = this.transport
      .then((api) => this.drain(api))
      .then(() => {
        if (this.deliveryRetry && !this.retry) {
          this.deliveryRetry = null
          this.changed()
        }
      })
      .catch((error: unknown) => {
        const reason =
          error instanceof FeishuUploadPermissionError ? 'upload-permission' : 'retrying'
        if (reason !== this.deliveryRetry) {
          this.deliveryRetry = reason
          this.changed()
        }
        this.retryWork()
      })
      .finally(() => {
        this.work = undefined
        if (this.again) {
          this.again = false
          this.wake()
        }
      })
  }
  private retryWork(): void {
    if (this.signal.aborted || this.retry) {
      return
    }
    this.retry = setTimeout(() => {
      this.retry = undefined
      this.wake()
    }, 15_000).unref()
  }
  private async drain(api: FeishuTransport): Promise<void> {
    const b = this.binding
    let row = await this.inbox.next(b.account)
    for (let count = 0; row && !this.signal.aborted && count < 32; count++) {
      const bot = this.bot()
      if (!bot) {
        return
      }
      const delivery = await deliverFeishuInboxRow(
        this.runtime,
        api,
        this.inbox,
        b,
        row,
        bot.agent,
        this.signal,
        () => Boolean(this.bot())
      )
      if (!delivery || this.signal.aborted) {
        return
      }
      if (delivery === 'backlog') {
        this.retryWork()
        break
      }
      if (delivery === 'review') {
        this.changed()
      }
      row = await this.inbox.next(b.account)
    }
    if (row && !this.retry && !this.signal.aborted) {
      this.again = true
    }
    const journal = getStructuredAgentSessionHost()?.deps.store.connectorReplies()
    if (!journal) {
      await this.runtime.ensureStructuredAgentSessionHost()
      this.retryWork()
      return
    }
    await drainFeishuOutbox(
      api,
      journal,
      this.inbox,
      this.binding,
      this.signal,
      () => !this.signal.aborted && Boolean(this.bot()),
      () => this.changed()
    )
    if (b.group && (await this.inbox.next(b.account))) {
      this.again = true
    }
  }
}
