import { z } from 'zod'
import {
  CONNECTOR_CLIENT_LIMITS,
  CONNECTOR_PATHS,
  ConnectorPollResponse,
  type ConnectorEvent
} from '../../shared/connectors/connector-cloud-contract'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { UNREADABLE_ANSWER, connectorStop, type ConnectorFailure } from './connector-cloud-request'
import { ConnectorActiveConversations } from './connector-active-conversations'
import { ConnectorDeliveryAcks } from './connector-delivery-acks'
import { connectorHelloSaid, sayConnectorHello } from './connector-hello'
import type { ConnectorPollClientOptions, ConnectorTransport } from './connector-machine'
import {
  foldConnectorReview,
  postConnectorBotMessage,
  postConnectorReply,
  type ConnectorBotPostBody,
  type ConnectorReplyBody
} from './connector-replies'
import * as pollControl from './connector-poll-control'
import { ConnectorOutboxSender } from './connector-outbox'
import { ConnectorEventRequests } from './connector-event-requests'
import { ConnectorClientSnapshots, type ConnectorClientHello } from './connector-snapshot-trace'
import { ConnectorWakePolls } from './connector-wake-channel'
const HELLO_AFTER_SILENCE_MS = 10 * 60_000
export type { ConnectorPollClientOptions } from './connector-machine'
export class ConnectorPollClient {
  readonly seam: ExternalConversationSeam
  private readonly host: ExternalConversationHost
  private readonly transport: ConnectorTransport
  private readonly stopped = new AbortController()
  private readonly deliveries: ConnectorDeliveryAcks
  private readonly eventSender: ConnectorOutboxSender<ConnectorEvent>
  private readonly random: () => number
  private readonly eventRequests: ConnectorEventRequests
  private helloRev: number | null = null
  private features: ReadonlySet<string> | null = null
  private helloSaid = ''
  private botsSaid = false
  private saying: Promise<ConnectorFailure | null> = Promise.resolve(null)
  private failures = 0
  private readonly respread = new pollControl.ConnectorRehelloSpread()
  private heardAt: number | null = null
  private warnedTrimmed = false
  private stopReason: string | null = null
  private posting = 0
  private readonly active = new ConnectorActiveConversations()
  private readonly snapshots = new ConnectorClientSnapshots(() => this.options.events)
  private readonly wake: ConnectorWakePolls
  private running: Promise<void> | undefined
  get cloudFeatures(): ReadonlySet<string> | null {
    return this.features
  }
  constructor(private readonly options: ConnectorPollClientOptions) {
    this.seam = options.seam
    this.transport = options.transport
    this.random = options.random ?? Math.random
    this.host = options.machine.conversationHost()
    this.wake = new ConnectorWakePolls(options, this.random, this.stopped.signal)
    const helloRev = (): number | null => this.helloRev
    this.deliveries = new ConnectorDeliveryAcks({
      seam: this.seam,
      host: this.host,
      machine: options.machine,
      send: (acks, rev) => this.post(CONNECTOR_PATHS.acks, rev, { v: 1, helloRev: rev, acks }),
      helloRev,
      random: this.random,
      signal: this.stopped.signal,
      outbox: () => options.events.replyAccount(),
      onUnblocked: () => this.wake.requestPoll()
    })
    this.eventRequests = new ConnectorEventRequests({
      events: options.events,
      watch: (listener) => this.seam.watch(this.host, listener),
      observe: (event) => this.active.observe(event),
      flush: () => this.eventSender.flush(),
      post: (body, rev, batch) => this.post(CONNECTOR_PATHS.events, rev, body, batch),
      rejected: (rev, failure) => {
        if (this.helloRev !== rev) {
          return null
        }
        this.helloRev = null
        this.wake.helloDropped()
        return this.backoff(failure)
      }
    })
    this.eventSender = new ConnectorOutboxSender(
      options.events,
      (events, rev, seq) => this.eventRequests.post(events, rev, seq),
      helloRev,
      this.random
    )
  }
  start(): void {
    this.seam.signal.addEventListener('abort', () => this.stop(), {
      once: true,
      signal: this.stopped.signal
    })
    this.watch()
    this.running = this.run()
  }
  sayChanged(): void {
    const say = (): Promise<ConnectorFailure | null> =>
      this.helloRev !== null ? this.helloIfOwed() : Promise.resolve(null)
    this.saying = this.saying.then(say, say)
    this.respread.cut()
  }
  reply(body: ConnectorReplyBody, proceed?: () => boolean) {
    const sent = this.features?.has('review') ? body : foldConnectorReview(body)
    const { transport, stopped, random } = this
    return this.posted(postConnectorReply(transport, sent, stopped.signal, random, proceed))
  }
  postAsBot(botId: string, body: ConnectorBotPostBody) {
    return this.posted(
      postConnectorBotMessage(this.transport, botId, body, this.stopped.signal, this.random)
    )
  }
  helloTaken(signal: AbortSignal): Promise<void> {
    const taken = (): boolean => this.helloRev !== null && this.botsSaid
    return this.until(taken, AbortSignal.any([this.stopped.signal, signal]))
  }
  settled(): Promise<void> {
    return this.until(() => this.nothingOwed(), this.stopped.signal)
  }
  private readonly until = (done: () => boolean, signal: AbortSignal): Promise<void> =>
    pollControl.waitUntil(done, () => this.saying, signal)
  private nothingOwed(): boolean {
    return (
      this.helloRev !== null &&
      JSON.stringify(connectorHelloSaid(this.options.machine, this.features)) === this.helloSaid &&
      this.deliveries.settled &&
      this.options.events.owed === 0 &&
      this.posting === 0 &&
      this.active.idle
    )
  }
  private posted<T>(post: Promise<T>): Promise<T> {
    this.posting++
    return post.finally(() => this.posting--)
  }
  stop(): void {
    this.stopped.abort()
    this.helloRev = null
    this.deliveries.stop()
    this.eventSender.stop()
    this.eventRequests.stop()
  }
  async stopAndDrain(): Promise<void> {
    this.stop()
    await Promise.all([this.running, this.saying, this.deliveries.drain()])
  }
  private async run(): Promise<void> {
    await this.options.machine.beforeFirstHello?.()
    while (!this.stopped.signal.aborted) {
      const stop = await this.cycle().catch((error: unknown) => {
        console.error('[connector] poll cycle failed', error)
        return this.backoff(UNREADABLE_ANSWER)
      })
      if (stop) {
        this.halt(stop)
      }
    }
    if (this.stopReason) {
      console.warn(`[connector] Orca Cloud stopped this connection: ${this.stopReason}`)
    }
  }
  private async cycle(): Promise<string | null> {
    const refused = await this.sayHello()
    if (refused) {
      return connectorStop(refused) ?? this.backoff(refused)
    }
    const { helloRev } = this
    const holdMs = await this.wake.hold(helloRev, () => this.helloRev, this.stopped.signal)
    if (helloRev === null || holdMs === null) {
      return null
    }
    const polledAt = Date.now()
    const outbox = this.options.events.replyAccount()
    const polled = await this.transport.call(
      CONNECTOR_PATHS.poll,
      holdMs === undefined ? { v: 1, helloRev } : { v: 1, helloRev, holdMs },
      ConnectorPollResponse,
      {
        timeoutMs: CONNECTOR_CLIENT_LIMITS.pollTimeoutMs,
        signal: this.stopped.signal
      }
    )
    // A stopped client admits nothing, even from an answer that arrived anyway.
    if (this.stopped.signal.aborted) {
      return null
    }
    if (!polled.ok) {
      await this.saying.catch(() => null)
      if (this.helloRev === helloRev && (polled.status === 409 || polled.status === null)) {
        this.helloRev = this.snapshots.drop(pollControl.connectorPollDropReason(polled))
        if (polled.status === 409) {
          return this.respread.wait(this.random, this.stopped.signal)
        }
      }
      this.wake.requestPoll()
      return polled.status === 409 ? null : (connectorStop(polled) ?? this.backoff(polled))
    }
    const answeredAt = performance.now()
    const silentMs = Date.now() - (this.heardAt ?? Date.now())
    if (silentMs > HELLO_AFTER_SILENCE_MS && this.helloRev === helloRev) {
      this.helloRev = this.snapshots.drop('silence')
    }
    this.heardAt = polledAt
    this.failures = 0
    const response = polled.value
    this.deliveries.reconcileAll(response.unsettled ?? [])
    const msLeft = (expiresAt: number): number =>
      expiresAt - response.serverNow - (performance.now() - answeredAt)
    this.deliveries.deliverAll(response.deliveries, msLeft, outbox)
    return pollControl.obeyConnectorPollControl(response.control, this.random, this.stopped.signal)
  }
  private sayHello(): Promise<ConnectorFailure | null> {
    const say = (): Promise<ConnectorFailure | null> => this.helloIfOwed()
    this.saying = this.saying.then(say, say)
    return this.saying
  }
  private async helloIfOwed(again = true): Promise<ConnectorFailure | null> {
    await this.eventRequests.waitForRetry()
    const { machine } = this.options
    const said = connectorHelloSaid(machine, this.features)
    if (
      this.helloRev !== null &&
      JSON.stringify(said) === this.helloSaid &&
      !this.options.events.needsSnapshot
    ) {
      return null
    }
    const sent = await sayConnectorHello(machine, said, this.transport, this.stopped.signal)
    if (!sent.ok) {
      this.features = said.paged && sent.status === 404 ? null : this.features
      return sent
    }
    const { answer, trimmed } = sent.value
    if (trimmed && !this.warnedTrimmed) {
      this.warnedTrimmed = true
      console.warn('[connector] the hello left out bots or triggers to fit what the cloud takes')
    }
    if (this.stopped.signal.aborted) {
      return null
    }
    this.helloSaid = JSON.stringify(said)
    this.botsSaid = said.bots !== null
    this.features = new Set(answer.features)
    const current = this.helloRev !== null
    this.helloRev = null
    this.options.events.useCloudFeatures(this.features, answer.helloRev)
    this.wake.offer(answer.wake ?? null)
    machine.helloAnswered?.(answer)
    this.watch({ rev: answer.helloRev, again, current })
    this.helloRev = answer.helloRev
    this.eventSender.resume()
    this.deliveries.resume()
    const changed = JSON.stringify(connectorHelloSaid(machine, this.features)) !== this.helloSaid
    return again && changed ? this.helloIfOwed(false) : null
  }
  private watch(hello?: ConnectorClientHello): void {
    this.snapshots.expect(hello)
    this.eventRequests.watch()
  }
  private readonly backoff = (failure: ConnectorFailure): Promise<null> =>
    pollControl.waitPollRetry(this.failures++, failure, this.random, this.stopped.signal)
  private async post(
    path: string,
    helloRev: number,
    body: unknown,
    batch?: readonly ConnectorEvent[]
  ): Promise<ConnectorFailure | null> {
    const sent = await this.transport.call(path, body, z.undefined(), {
      signal: this.stopped.signal,
      requests: batch && this.options.events.requestsFor(batch)
    })
    if (sent.ok) {
      return null
    }
    if (sent.status === 409 && this.helloRev === helloRev) {
      this.helloRev = this.snapshots.drop('post-409')
      this.wake.helloDropped()
    }
    const stop = connectorStop(sent)
    if (stop) {
      this.halt(stop)
    }
    return sent
  }
  /** Only a running client may stop for a reason; a retired one's late answers mean nothing. */
  private halt(reason: string): void {
    if (!this.stopped.signal.aborted) {
      this.stopReason = reason
      this.stop()
      this.options.onHalt?.(reason)
    }
  }
}
