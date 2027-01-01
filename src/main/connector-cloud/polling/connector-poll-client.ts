// The machine side of the connector: one held poll, two confirmations per delivery, and turn events back.
import { z } from 'zod'
import * as contract from '#shared/connectors/connector-cloud-contract'
import type { ExternalConversationHost } from '../../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../../external-conversations/external-conversation-seam'
import { UNREADABLE_ANSWER, connectorStop, type ConnectorFailure } from '../connector-cloud-request'
import { ConnectorActiveConversations } from '../connector-active-conversations'
import { ConnectorDeliveryAcks } from '../connector-delivery-acks'
import { connectorHelloSaid, sayConnectorHello } from '../connector-hello'
import type { ConnectorPollClientOptions, ConnectorTransport } from '../connector-machine'
import * as connectorReplies from '../connector-replies'
import * as pollControl from './connector-poll-control'
import { ConnectorOutboxSender } from '../connector-outbox'
import { ConnectorEventRequests } from '../connector-event-requests'
import { ConnectorClientSnapshots, type ConnectorClientHello } from '../connector-snapshot-trace'
import { ConnectorWakePolls } from './connector-wake-polls'
import { CONNECTOR_CLOUD_BOT_SHARES_FEATURE } from '#shared/connector-cloud-features'

// The cloud forgets a machine's running workers once it has been silent 15 minutes (its last-seen is
// a minute coarse); back from a silence near that, a fresh hello's snapshot restates them.
const HELLO_AFTER_SILENCE_MS = 10 * 60_000
const BOTS_MOVED_TOGETHER_MS = 1_000
// How long a press of Share waits for the cloud to have it, before it goes without an email.
const SHARES_HELD_WAIT_MS = 5_000
const REVIEW_FEATURE: contract.ConnectorCloudFeature = 'review'

export class ConnectorPollClient {
  readonly seam: ExternalConversationSeam
  private readonly host: ExternalConversationHost
  private readonly transport: ConnectorTransport
  private readonly stopped = new AbortController()
  private readonly deliveries: ConnectorDeliveryAcks
  private readonly eventSender: ConnectorOutboxSender<contract.ConnectorEvent>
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
  private hadHello = false
  // The shares that hello listed, and those of them the cloud holds.
  private shares = { listed: new Set<string>(), held: new Set<string>() }
  // Hellos go one at a time, so a late answer never replaces a newer revision.
  private saying: Promise<ConnectorFailure | null> = Promise.resolve(null)
  private movedHello: NodeJS.Timeout | null = null
  private readonly pollBackoff = new pollControl.ConnectorPollBackoff()
  private readonly respread = new pollControl.ConnectorRehelloSpread()
  // When the last answered poll went out; failed ones don't count.
  private heardAt: number | null = null
  private warnedTrimmed = false
  private stopReason: string | null = null
  // Replies and bot posts still in flight.
  private posting = 0
  private readonly active = new ConnectorActiveConversations()
  // Why each snapshot this client takes was taken, for its trace.
  private readonly snapshots = new ConnectorClientSnapshots(() => this.options.events)
  private readonly wake: ConnectorWakePolls

  get cloudFeatures(): ReadonlySet<string> | null {
    return this.features
  }
  readonly hasActiveHello = (): boolean => this.helloRev !== null

  constructor(private readonly options: ConnectorPollClientOptions) {
    this.seam = options.seam
    this.transport = options.transport
    this.random = options.random ?? Math.random
    this.host = { ...options.machine.conversationHost(), account: options.events.account }
    this.wake = new ConnectorWakePolls(options, this.random, this.stopped.signal)
    this.deliveries = new ConnectorDeliveryAcks({
      seam: this.seam,
      host: this.host,
      machine: options.machine,
      send: (acks, rev) =>
        this.post(contract.CONNECTOR_PATHS.acks, rev, { v: 1, helloRev: rev, acks }),
      helloRev: () => this.helloRev,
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
      post: (body, rev, batch) => this.post(contract.CONNECTOR_PATHS.events, rev, body, batch),
      rejected: (rev, failure) => {
        if (this.helloRev !== rev) {
          return null
        }
        this.helloRev = null
        this.wake.helloDropped()
        return this.backoff(failure, true)
      }
    })
    // Every hello restarts the numbering with a snapshot.
    this.eventSender = new ConnectorOutboxSender(
      options.events,
      (events, rev, seq) => this.eventRequests.post(events, rev, seq),
      () => this.helloRev,
      this.random
    )
  }

  start(): void {
    // A disable disposes the seam; nothing here may outlive it.
    const { signal } = this.stopped
    this.seam.signal.addEventListener('abort', () => this.stop(), { once: true, signal })
    this.pollBackoff.attachResume(signal, () => this.respread.cut())
    // Turn ends that finish before the first hello still reach the outbox; only sending waits for it.
    this.watch()
    void this.run()
  }

  /**
   * Says a changed hello now rather than after the held poll, so the cloud sees a new or edited bot at once.
   * The poll stays held: the cloud refuses it under the old hello without handing it anything.
   */
  sayChanged(): void {
    // Checked once the hello in flight lands: a change during the first one is not left to the next cycle.
    const say = async () => {
      // A refused poll keeps its hello, but the cloud's Retry-After holds for a new one too.
      await this.pollBackoff.waitFloor(this.stopped.signal)
      return this.helloRev === null ? null : this.helloIfOwed()
    }
    this.saying = this.saying.then(say, say)
    // Waiting out a 409's spread or suspended rehello: the next cycle says it now.
    this.respread.cut()
    this.pollBackoff.requestForegroundHello()
  }

  /** Says hello again although nothing changed here: what the cloud offers did. False when the cloud didn't take it. */
  async sayAgain(): Promise<boolean> {
    let asked = false
    // After a hello in flight, which would otherwise mark this one as already said.
    const forget = () => ((asked = true), (this.helloSaid = ''), null)
    this.saying = this.saying.then(forget, forget)
    this.sayChanged()
    await this.helloTaken()
    return asked && this.helloRev !== null && this.helloSaid !== ''
  }

  /** Says hello again: the cloud kept none of the rules said for a bot before it was here. Bots shown
   *  together move together, so one hello says them all. Unlike `sayAgain` it cuts no wait short: with
   *  no current hello (stopped, or one is due after a 409) it leaves that to the next one. */
  readonly botMoved = (): void => {
    const say = async () => {
      await this.pollBackoff.waitFloor(this.stopped.signal)
      if (this.helloRev === null) {
        return null
      }
      this.helloSaid = ''
      return this.helloIfOwed()
    }
    this.movedHello ??= setTimeout(() => {
      this.movedHello = null
      this.saying = this.saying.then(say, say)
    }, BOTS_MOVED_TOGETHER_MS)
    this.movedHello.unref()
  }

  /** Posts an agent's reply to its conversation's thread while this client runs. `observe` sees
   *  its requests, telling a reply that never left from one that may have posted. */
  reply(
    body: connectorReplies.ConnectorReplyBody,
    proceed?: () => boolean,
    observe?: (transport: ConnectorTransport) => ConnectorTransport
  ) {
    const sent = this.features?.has(REVIEW_FEATURE)
      ? body
      : connectorReplies.foldConnectorReview(body)
    const transport = observe ? observe(this.transport) : this.transport
    const { stopped, random } = this
    return this.posted(
      connectorReplies.postConnectorReply(transport, sent, stopped.signal, random, proceed)
    )
  }

  /** Posts as a bot in one of its app's channels while this client runs. */
  postAsBot(botId: string, body: connectorReplies.ConnectorBotPostBody) {
    const { transport, stopped, random } = this
    return this.posted(
      connectorReplies.postConnectorBotMessage(transport, botId, body, stopped.signal, random)
    )
  }

  /** Resolves after an accepted hello, a stop, or the setup wait's deadline. */
  helloTaken(attended = false): Promise<void> {
    if (attended && this.helloRev === null) {
      // Somebody waits: not for the rest of a wait a dropped connection left.
      this.pollBackoff.cut()
      this.respread.cut()
    }
    return this.pollBackoff.waitForegroundUntil(
      () => this.helloRev !== null && this.botsSaid,
      () => this.saying,
      this.stopped.signal,
      10_000
    )
  }

  /** Which of these shares the cloud holds, once it took a hello listing them; none when that takes too long.
   *  One it didn't hold last time is asked for again, now rather than after a retry's wait. */
  async sharesHeld(shareIds: readonly string[]): Promise<string[]> {
    if (this.helloRev === null) {
      // Cut off since: another computer may have taken this one's place, so only a new hello tells.
      this.shares = { listed: new Set(), held: new Set() }
    }
    const { listed, held } = this.shares
    const missing = shareIds.filter((id) => !held.has(id))
    if (missing.length > 0) {
      // Only what was listed and not held needs the same hello again; anything new changes it anyway.
      if (missing.filter((id) => listed.delete(id)).length > 0) {
        this.helloSaid = ''
      }
      this.pollBackoff.cut()
      this.sayChanged()
    }
    await this.pollBackoff.waitForegroundUntil(
      () => shareIds.every((id) => this.shares.listed.has(id)),
      () => this.saying,
      this.stopped.signal,
      SHARES_HELD_WAIT_MS
    )
    return this.stopped.signal.aborted ? [] : shareIds.filter((id) => this.shares.held.has(id))
  }

  private readonly saidNow = () =>
    connectorHelloSaid(this.options.machine, this.features, this.options.events.account)

  /** Resolves after the current hello and all work settle, or once stopped. */
  settled(): Promise<void> {
    const ready = () =>
      this.idle &&
      this.options.events.owed === 0 &&
      this.helloRev !== null &&
      JSON.stringify(this.saidNow()) === this.helloSaid
    return this.until(ready, this.stopped.signal)
  }

  private readonly until = (done: () => boolean, signal: AbortSignal): Promise<void> =>
    pollControl.waitUntil(done, () => this.saying, signal)

  get idle(): boolean {
    return this.deliveries.settled && !this.posting && this.active.idle
  }

  private posted<T>(post: Promise<T>): Promise<T> {
    this.posting++
    return post.finally(() => this.posting--)
  }

  stop(): void {
    this.stopped.abort()
    this.pollBackoff.stop()
    // Confirmations still owed are listed as unsettled after the next hello and settled from receipts.
    this.helloRev = null
    this.deliveries.stop()
    this.eventSender.stop()
    this.eventRequests.stop()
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

  /** One hello-if-needed and one held poll; returns why to stop, or null to go on. */
  private async cycle(): Promise<string | null> {
    const { signal } = this.stopped
    await this.pollBackoff.waitUnattendedRehello(this.helloRev === null && this.hadHello, signal)
    const refused = signal.aborted ? null : await this.sayHello()
    if (signal.aborted || refused) {
      return refused ? (connectorStop(refused) ?? this.backoff(refused, true)) : null
    }
    const { helloRev } = this
    // Stopped during the hello (null), or a wake-channel wait that ended without a poll.
    const holdMs = await this.wake.hold(helloRev, () => this.helloRev, signal)
    if (helloRev === null || holdMs === null) {
      return null
    }
    const polledAt = Date.now()
    // The capability of the hello this poll runs under, whatever a newer one says by its answer.
    const outbox = this.options.events.replyAccount()
    const body = holdMs === undefined ? { v: 1, helloRev } : { v: 1, helloRev, holdMs }
    const polled = await this.transport.call(
      contract.CONNECTOR_PATHS.poll,
      body,
      contract.ConnectorPollResponse,
      { timeoutMs: contract.CONNECTOR_CLIENT_LIMITS.pollTimeoutMs, signal, background: true }
    )
    // A final refusal stops now, whatever hello is in flight. A stopped client admits nothing, even
    // from an answer that arrived anyway (and `halt` ignores its reason).
    const stop = polled.ok ? null : connectorStop(polled)
    if (signal.aborted || stop) {
      return stop
    }
    if (!polled.ok) {
      // A hello in flight (sayChanged) may already replace this one: let it land before deciding.
      await this.saying.catch(() => null)
      // A lost answer (null) may have carried this hello's one list of unsettled deliveries; a new hello
      // lists them again. A 409 asks for one. A 5xx rolled back, so it keeps the hello. Either way only
      // if one said meanwhile did not already replace it.
      if (this.helloRev === helloRev && (polled.status === 409 || polled.status === null)) {
        this.helloRev = this.snapshots.drop(pollControl.connectorPollDropReason(polled))
        // A 409 that dropped this hello waits a random spread first: a deploy may have asked many
        // hosts at once. The first hello, and one a newer hello already answered, go at once.
        if (polled.status === 409) {
          return this.respread.wait(this.random, this.stopped.signal)
        }
      }
      // A failed poll on the wake channel goes again after the backoff, not at the safety poll.
      this.wake.requestPoll()
      return polled.status === 409 ? null : this.backoff(polled)
    }
    const answeredAt = performance.now()
    // After a long sleep or outage, a fresh snapshot restates workers the cloud may have forgotten.
    const silentMs = Date.now() - (this.heardAt ?? Date.now())
    if (silentMs > HELLO_AFTER_SILENCE_MS && this.helloRev === helloRev) {
      this.helloRev = this.snapshots.drop('silence')
    }
    this.heardAt = polledAt
    this.pollBackoff.reset()
    const response = polled.value
    this.deliveries.reconcileAll(response.unsettled ?? [])
    // serverNow is stamped when the cloud answers, after the hold, so the deadline runs from the answer.
    const msLeft = (expiresAt: number): number =>
      expiresAt - response.serverNow - (performance.now() - answeredAt)
    this.deliveries.deliverAll(response.deliveries, msLeft, outbox)
    if (response.refillItemAsks === true) {
      this.options.onRefillItemAsks?.()
    }
    return pollControl.obeyConnectorPollControl(response.control, this.random, this.stopped.signal)
  }

  private sayHello(): Promise<ConnectorFailure | null> {
    const say = () => this.helloIfOwed()
    return (this.saying = this.saying.then(say, say))
  }

  /** Null once the cloud took what this machine says now; otherwise why not. Each hello gets a fresh watch and snapshot. */
  private async helloIfOwed(again = true): Promise<ConnectorFailure | null> {
    await this.eventRequests.waitForRetry()
    this.pollBackoff.clearForegroundHello()
    const { machine, events } = this.options
    await machine.sharesSaved?.()
    const said = this.saidNow()
    const saidJson = JSON.stringify(said)
    if (this.helloRev !== null && saidJson === this.helloSaid && !events.needsSnapshot) {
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
    await (!this.hadHello ? this.seam.warmCloudPrompts?.(this.host) : null)
    if (this.stopped.signal.aborted) {
      return null
    }
    this.helloSaid = saidJson
    this.botsSaid = said.bots !== null
    const listed = said.bots?.flatMap((bot) => bot.sharedWith?.map((share) => share.shareId) ?? [])
    // An older cloud that knows shares doesn't say: taking the hello stands for all it listed.
    const knowsShares = answer.features?.includes(CONNECTOR_CLOUD_BOT_SHARES_FEATURE)
    const held = answer.sharesHeld ?? (knowsShares ? listed : [])
    this.shares = { listed: new Set(listed), held: new Set(held) }
    this.hadHello = true
    this.features = new Set(answer.features)
    const current = this.helloRev !== null
    this.helloRev = null
    this.options.events.useCloudFeatures(this.features, answer.helloRev)
    this.wake.offer(answer.wake ?? null)
    machine.botMarks?.heard(events.account, said, answer.marks)
    machine.helloAnswered?.(answer, this.deliveries.webhookEnded)
    // A fresh watch's first event is the snapshot, which opens this hello's numbered events.
    this.watch({ rev: answer.helloRev, again, current })
    this.helloRev = answer.helloRev
    this.eventSender.resume()
    this.deliveries.resume()
    // The answer's features can change what to say, e.g. bots left out until it said it takes pages.
    const changed = JSON.stringify(this.saidNow()) !== this.helloSaid
    return again && changed ? this.helloIfOwed(false) : null
  }

  private watch(hello?: ConnectorClientHello): void {
    this.snapshots.expect(hello)
    this.eventRequests.watch()
  }

  private readonly backoff = (failure: ConnectorFailure, foreground = false): Promise<null> =>
    this.pollBackoff.wait(failure, this.random, this.stopped.signal, foreground)

  private async post(
    path: string,
    helloRev: number,
    body: unknown,
    // An events batch: the request is watched for its snapshot's trace, if it carries one.
    batch?: readonly contract.ConnectorEvent[]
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
