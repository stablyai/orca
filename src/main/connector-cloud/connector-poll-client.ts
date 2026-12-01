// The machine side of the connector: one held poll, two confirmations per delivery, and turn events back.
import { z } from 'zod'
import {
  CONNECTOR_PATHS,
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
import { ConnectorPollCycle } from './connector-poll-cycle'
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
  // The hello the cloud took, which scopes the poll and everything sent; null until then, once the cloud
  // says it is no longer current, and once stopped. A new hello only replaces it. The cloud refuses
  // anything under another hello with 409, so a 204 always means applied.
  private helloRev: number | null = null
  // From the last hello answer; null until one arrives.
  private features: ReadonlySet<string> | null = null
  // What that hello said.
  private helloSaid = ''
  // Whether it listed the bots; one sent before the cloud said it takes pages leaves them out.
  private botsSaid = false
  // Hellos go one at a time, so a late answer never replaces a newer revision.
  private saying: Promise<ConnectorFailure | null> = Promise.resolve(null)
  private warnedTrimmed = false
  private stopReason: string | null = null
  // Replies and bot posts still in flight.
  private posting = 0
  private readonly active = new ConnectorActiveConversations()
  // Why each snapshot this client takes was taken, for its trace.
  private readonly snapshots = new ConnectorClientSnapshots(() => this.options.events)
  private readonly wake: ConnectorWakePolls
  private running: Promise<void> | undefined
  private readonly pollCycle: ConnectorPollCycle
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
        return this.pollCycle.backoff(failure)
      }
    })
    // Every hello restarts the numbering with a snapshot.
    this.eventSender = new ConnectorOutboxSender(
      options.events,
      (events, rev, seq) => this.eventRequests.post(events, rev, seq),
      helloRev,
      this.random
    )
    this.pollCycle = new ConnectorPollCycle(
      {
        transport: this.transport,
        events: options.events,
        wake: this.wake,
        deliveries: this.deliveries,
        snapshots: this.snapshots,
        signal: this.stopped.signal,
        random: this.random
      },
      {
        helloRev: () => this.helloRev,
        setHelloRev: (revision) => {
          this.helloRev = revision
        },
        sayHello: () => this.sayHello(),
        saying: () => this.saying
      }
    )
  }
  start(): void {
    // A disable disposes the seam; nothing here may outlive it.
    this.seam.signal.addEventListener('abort', () => this.stop(), {
      once: true,
      signal: this.stopped.signal
    })
    // Turn ends that finish before the first hello still reach the outbox; only sending waits for it.
    this.watch()
    this.running = this.run()
  }
  /**
   * Says a changed hello now rather than after the held poll, so the cloud sees a new or edited bot at once.
   * The poll stays held: the cloud refuses it under the old hello without handing it anything.
   */
  sayChanged(): void {
    // Checked once the hello in flight lands: a change during the first one is not left to the next cycle.
    const say = (): Promise<ConnectorFailure | null> =>
      this.helloRev !== null ? this.helloIfOwed() : Promise.resolve(null)
    this.saying = this.saying.then(say, say)
    // Waiting out a 409's spread with no hello: the next cycle says it now.
    this.pollCycle.respread.cut()
  }
  /** Posts an agent's reply to its conversation's thread while this client runs. */
  reply(body: ConnectorReplyBody, proceed?: () => boolean) {
    const sent = this.features?.has('review') ? body : foldConnectorReview(body)
    const { transport, stopped, random } = this
    return this.posted(postConnectorReply(transport, sent, stopped.signal, random, proceed))
  }
  /** Posts as a bot in one of its app's channels while this client runs. */
  postAsBot(botId: string, body: ConnectorBotPostBody) {
    return this.posted(
      postConnectorBotMessage(this.transport, botId, body, this.stopped.signal, this.random)
    )
  }
  /** Resolves once the cloud took a hello from this client, once it stops, or once `signal` aborts. */
  helloTaken(signal: AbortSignal): Promise<void> {
    const taken = (): boolean => this.helloRev !== null && this.botsSaid
    return this.until(taken, AbortSignal.any([this.stopped.signal, signal]))
  }
  /** Resolves once the cloud took the current hello, no linked turn or worker runs, and nothing is owed; or once stopped. */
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
    // Confirmations still owed are listed as unsettled after the next hello and settled from receipts.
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
      const stop = await this.pollCycle.run().catch((error: unknown) => {
        console.error('[connector] poll cycle failed', error)
        return this.pollCycle.backoff(UNREADABLE_ANSWER)
      })
      if (stop) {
        this.halt(stop)
      }
    }
    if (this.stopReason) {
      console.warn(`[connector] Orca Cloud stopped this connection: ${this.stopReason}`)
    }
  }
  private sayHello(): Promise<ConnectorFailure | null> {
    const say = (): Promise<ConnectorFailure | null> => this.helloIfOwed()
    // A failed one does not hold up the next.
    this.saying = this.saying.then(say, say)
    return this.saying
  }
  /** Null once the cloud took what this machine says now; otherwise why not. Each hello gets a fresh watch and snapshot. */
  private async helloIfOwed(again = true): Promise<ConnectorFailure | null> {
    await this.eventRequests.waitForRetry()
    const { machine } = this.options
    const said = connectorHelloSaid(machine, this.features)
    // A hello restarts the numbered events with a snapshot, which also restates anything the caps dropped.
    if (
      this.helloRev !== null &&
      JSON.stringify(said) === this.helloSaid &&
      !this.options.events.needsSnapshot
    ) {
      return null
    }
    const sent = await sayConnectorHello(machine, said, this.transport, this.stopped.signal)
    if (!sent.ok) {
      // A cloud rolled back to one without pages: ask again what it takes.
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
    // A fresh watch's first event is the snapshot, which opens this hello's numbered events.
    this.watch({ rev: answer.helloRev, again, current })
    this.helloRev = answer.helloRev
    this.eventSender.resume()
    this.deliveries.resume()
    // The answer's features can change what to say, e.g. bots left out until it said it takes pages.
    const changed = JSON.stringify(connectorHelloSaid(machine, this.features)) !== this.helloSaid
    return again && changed ? this.helloIfOwed(false) : null
  }
  private watch(hello?: ConnectorClientHello): void {
    this.snapshots.expect(hello)
    this.eventRequests.watch()
  }
  private async post(
    path: string,
    helloRev: number,
    body: unknown,
    // An events batch: the request is watched for its snapshot's trace, if it carries one.
    batch?: readonly ConnectorEvent[]
  ): Promise<ConnectorFailure | null> {
    const sent = await this.transport.call(path, body, z.undefined(), {
      signal: this.stopped.signal,
      requests: batch && this.options.events.requestsFor(batch)
    })
    if (sent.ok) {
      return null
    }
    // That hello is no longer current, e.g. a retired client's late one landed after it: say hello again.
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
