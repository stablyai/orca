import { randomUUID } from 'node:crypto'
import type { BotDingTalkPairing, BotDingTalkStatus } from '../../shared/bots/dingtalk-local'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { runtimeConversationHost } from '../external-conversations/external-conversation-runtime-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { LocalConnectorHost } from '../local-connectors/local-connector-hosts'
import {
  dingTalkSealing,
  sealDingTalkCredentials,
  unsealDingTalkCredentials,
  type DingTalkCredentials
} from './dingtalk-credentials'
import { DingTalkInbox, type DingTalkState } from './dingtalk-inbox'
import { newDingTalkPairing, type DingTalkPairing } from './dingtalk-pairing'
import { DingTalkOpenApi } from './dingtalk-openapi'
import { DingTalkDelivery } from './dingtalk-delivery'
import type { runDingTalkStream } from './dingtalk-stream-client'

const runStream: typeof runDingTalkStream = async (...args) =>
  (await import('./dingtalk-stream-client')).runDingTalkStream(...args)

type Connection = {
  id: string
  abort: AbortController
  delivery: DingTalkDelivery
  stream: Promise<void>
}

export class DingTalkLocalHost implements LocalConnectorHost {
  private readonly inbox: DingTalkInbox
  private readonly ready: Promise<void>
  private connected: Connection | undefined
  private pairing: DingTalkPairing | undefined
  private watcher: { seam: ExternalConversationSeam; release: () => void } | undefined
  private online = false
  private connectionProblem: BotDingTalkStatus['connectionProblem'] = null
  private broken = false
  private stopped = false
  private lifecycle = Promise.resolve()

  constructor(
    private readonly runtime: OrcaRuntimeService,
    directory: string,
    private readonly isFenced: () => boolean,
    private readonly stream: typeof runDingTalkStream = runStream
  ) {
    this.inbox = new DingTalkInbox(directory)
    this.ready = this.restore().catch(() => {
      this.broken = true
    })
  }

  private async restore(): Promise<void> {
    const state = await this.inbox.read()
    if (state && this.hasBot(state.botId)) {
      this.start(state, unsealDingTalkCredentials(state.sealedCredentials))
    } else if (state) {
      await this.inbox.change(() => null)
    }
  }

  async status(botId: string): Promise<BotDingTalkStatus> {
    await this.ready
    const state = await this.inbox.read().catch(() => null)
    const own = state?.botId === botId ? state : null
    const link =
      state && !own
        ? 'another-bot'
        : this.broken
          ? 'unavailable'
          : !own
            ? 'unconfigured'
            : own.owner
              ? 'paired'
              : 'unpaired'
    return {
      link,
      sealing: dingTalkSealing().kind,
      online: own !== null && this.online,
      connectionProblem: own ? this.connectionProblem : null,
      replyNeedsReview: own?.replyNeedsReview === true
    }
  }

  configure(botId: string, credentials: DingTalkCredentials): Promise<BotDingTalkStatus> {
    return this.serialize(() => this.saveConnection(botId, credentials))
  }

  private async saveConnection(
    botId: string,
    credentials: DingTalkCredentials
  ): Promise<BotDingTalkStatus> {
    await this.ready
    const sealedCredentials = await sealDingTalkCredentials(credentials)
    const next: DingTalkState = {
      version: 1,
      botId,
      connectionId: randomUUID(),
      sealedCredentials,
      pending: [],
      recent: []
    }
    await this.inbox.change((prior) => {
      if (prior || this.stopped || this.isFenced() || !this.hasBot(botId)) {
        throw new Error('dingtalk_connection_unavailable')
      }
      return next
    })
    this.broken = false
    this.start(next, credentials)
    this.changed()
    return this.status(botId)
  }

  async pair(botId: string): Promise<BotDingTalkPairing> {
    await this.ready
    const pairing = newDingTalkPairing()
    await this.inbox.change((state) => {
      if (
        state?.botId !== botId ||
        state.owner ||
        this.connected?.id !== state.connectionId ||
        !this.runtime.bots.enabled() ||
        this.isFenced()
      ) {
        throw new Error('dingtalk_pairing_unavailable')
      }
      this.pairing = pairing
      return state
    })
    return { code: pairing.code, expiresAt: pairing.expiresAt }
  }

  disconnect(botId: string): Promise<void> {
    return this.serialize(() => this.removeConnection(botId))
  }

  private async removeConnection(botId: string): Promise<void> {
    await this.ready
    let connectionId: string | undefined
    await this.inbox.change((state) => {
      if (state?.botId !== botId) {
        return state
      }
      connectionId = state.connectionId
      return null
    }, true)
    if (connectionId && this.connected?.id === connectionId) {
      await this.stopConnection()
    }
    if (connectionId || (this.broken && (await this.inbox.read()) === null)) {
      this.broken = false
      this.changed()
    }
  }

  repliesFilled(): void {
    this.connected?.delivery.wake()
  }

  botsChanged(): void {
    void this.serialize(async () => {
      await this.ready
      if (this.stopped || this.isFenced()) {
        return
      }
      const state = await this.inbox.read()
      if (!state) {
        return
      }
      if (!this.hasBot(state.botId)) {
        await this.removeConnection(state.botId)
      } else if (this.runtime.bots.enabled()) {
        if (this.connected) {
          this.repliesFilled()
        } else {
          this.start(state, unsealDingTalkCredentials(state.sealedCredentials))
        }
      } else if (this.connected) {
        await this.stopConnection()
        this.changed()
      }
    }).catch(() => {})
  }

  async dismissReplyReview(botId: string): Promise<BotDingTalkStatus> {
    await this.ready
    await this.inbox.change((state) =>
      state?.botId === botId && state.replyNeedsReview
        ? { ...state, replyNeedsReview: false }
        : state
    )
    this.changed()
    return this.status(botId)
  }

  rewatch(): void {
    this.watcher?.release()
    this.watcher = undefined
    this.repliesFilled()
  }

  async stop(): Promise<void> {
    this.stopped = true
    await this.stopConnection()
  }

  private async stopConnection(): Promise<void> {
    const connection = this.connected
    this.connected = undefined
    this.pairing = undefined
    this.online = false
    this.connectionProblem = null
    this.watcher?.release()
    this.watcher = undefined
    connection?.abort.abort()
    if (connection) {
      await Promise.allSettled([connection.stream, connection.delivery.stopped()])
    }
  }

  private start(state: DingTalkState, credentials: DingTalkCredentials): void {
    if (this.stopped || this.isFenced() || !this.runtime.bots.enabled()) {
      return
    }
    const id = state.connectionId
    const abort = new AbortController()
    const delivery = new DingTalkDelivery({
      runtime: this.runtime,
      inbox: this.inbox,
      id,
      api: new DingTalkOpenApi(credentials),
      signal: abort.signal,
      watch: (seam) => this.watch(seam),
      changed: () => this.changed()
    })
    this.connected = {
      id,
      abort,
      delivery,
      stream: this.stream(
        credentials,
        {
          admit: (data) => this.admit(data, credentials.clientId, id, abort.signal),
          connected: (online, error) => {
            const problem = error ?? null
            if (
              !abort.signal.aborted &&
              (this.online !== online || this.connectionProblem !== problem)
            ) {
              this.online = online
              this.connectionProblem = problem
              this.changed()
            }
          }
        },
        abort.signal
      ).catch(() => {
        if (!abort.signal.aborted) {
          this.broken = true
          this.changed()
        }
      })
    }
    delivery.wake()
  }

  private async admit(
    data: string,
    clientId: string,
    id: string,
    signal: AbortSignal
  ): Promise<void> {
    const outcome = await this.inbox.admit(
      data,
      clientId,
      id,
      () => this.pairing,
      (botId) =>
        !signal.aborted &&
        !this.stopped &&
        !this.isFenced() &&
        this.runtime.bots.enabled() &&
        (botId === undefined || this.hasBot(botId))
    )
    if (outcome === 'pair') {
      this.pairing = undefined
      this.changed()
    }
    if (outcome !== 'ignore') {
      this.repliesFilled()
    }
  }

  private watch(seam: ExternalConversationSeam): void {
    if (this.watcher?.seam === seam || this.stopped) {
      return
    }
    this.watcher?.release()
    this.watcher = { seam, release: seam.watch(runtimeConversationHost(this.runtime), () => {}) }
  }

  private hasBot(botId: string): boolean {
    return this.runtime.bots.list().some(({ id }) => id === botId)
  }

  private changed(): void {
    if (!this.stopped && !this.isFenced()) {
      this.runtime.notifyBotsChanged({ kinds: ['settings', 'bot'] })
    }
  }

  private serialize<Result>(operation: () => Promise<Result>): Promise<Result> {
    const task = this.lifecycle.then(operation)
    this.lifecycle = task.then(
      () => undefined,
      () => undefined
    )
    return task
  }
}
