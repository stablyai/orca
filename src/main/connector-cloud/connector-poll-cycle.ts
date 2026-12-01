import {
  CONNECTOR_CLIENT_LIMITS,
  CONNECTOR_PATHS,
  ConnectorPollResponse
} from '../../shared/connectors/connector-cloud-contract'
import { connectorStop, type ConnectorFailure } from './connector-cloud-request'
import type { ConnectorTransport } from './connector-machine'
import type { ConnectorTurnEvents } from './connector-turn-events'
import type { ConnectorWakePolls } from './connector-wake-channel'
import type { ConnectorDeliveryAcks } from './connector-delivery-acks'
import type { ConnectorClientSnapshots } from './connector-snapshot-trace'
import * as pollControl from './connector-poll-control'

// The cloud forgets a machine's running workers once it has been silent 15 minutes (its last-seen is
// a minute coarse); back from a silence near that, a fresh hello's snapshot restates them.
const HELLO_AFTER_SILENCE_MS = 10 * 60_000

export class ConnectorPollCycle {
  private failures = 0
  readonly respread = new pollControl.ConnectorRehelloSpread()
  // When the last answered poll went out; failed ones don't count.
  private heardAt: number | null = null
  constructor(
    private readonly options: {
      transport: ConnectorTransport
      events: ConnectorTurnEvents
      wake: ConnectorWakePolls
      deliveries: ConnectorDeliveryAcks
      snapshots: ConnectorClientSnapshots
      signal: AbortSignal
      random: () => number
    },
    private readonly state: {
      helloRev: () => number | null
      setHelloRev: (revision: number | null) => void
      sayHello: () => Promise<ConnectorFailure | null>
      saying: () => Promise<ConnectorFailure | null>
    }
  ) {}

  /** One hello-if-needed and one held poll; returns why to stop, or null to go on. */
  async run(): Promise<string | null> {
    const refused = await this.state.sayHello()
    if (refused) {
      return connectorStop(refused) ?? this.backoff(refused)
    }
    const helloRev = this.state.helloRev()
    // Stopped during the hello (null), or a wake-channel wait that ended without a poll.
    const holdMs = await this.options.wake.hold(
      helloRev,
      () => this.state.helloRev(),
      this.options.signal
    )
    if (helloRev === null || holdMs === null) {
      return null
    }
    const polledAt = Date.now()
    // The capability of the hello this poll runs under, whatever a newer one says by its answer.
    const outbox = this.options.events.replyAccount()
    const polled = await this.options.transport.call(
      CONNECTOR_PATHS.poll,
      // Only a poll on the wake channel says how long to hold; any other is held as before.
      holdMs === undefined ? { v: 1, helloRev } : { v: 1, helloRev, holdMs },
      ConnectorPollResponse,
      {
        timeoutMs: CONNECTOR_CLIENT_LIMITS.pollTimeoutMs,
        signal: this.options.signal
      }
    )
    // A stopped client admits nothing, even from an answer that arrived anyway.
    if (this.options.signal.aborted) {
      return null
    }
    if (!polled.ok) {
      // A hello in flight (sayChanged) may already replace this one: let it land before deciding.
      await this.state.saying().catch(() => null)
      // A lost answer (null) may have carried this hello's one list of unsettled deliveries; a new hello
      // lists them again. A 409 asks for one. A 5xx rolled back, so it keeps the hello. Either way only
      // if one said meanwhile did not already replace it.
      if (this.state.helloRev() === helloRev && (polled.status === 409 || polled.status === null)) {
        this.state.setHelloRev(
          this.options.snapshots.drop(pollControl.connectorPollDropReason(polled))
        )
        // A 409 that dropped this hello waits a random spread first: a deploy may have asked many
        // hosts at once. The first hello, and one a newer hello already answered, go at once.
        if (polled.status === 409) {
          return this.respread.wait(this.options.random, this.options.signal)
        }
      }
      // A failed poll on the wake channel goes again after the backoff, not at the safety poll.
      this.options.wake.requestPoll()
      return polled.status === 409 ? null : (connectorStop(polled) ?? this.backoff(polled))
    }
    const answeredAt = performance.now()
    // After a long sleep or outage, a fresh snapshot restates workers the cloud may have forgotten.
    const silentMs = Date.now() - (this.heardAt ?? Date.now())
    if (silentMs > HELLO_AFTER_SILENCE_MS && this.state.helloRev() === helloRev) {
      this.state.setHelloRev(this.options.snapshots.drop('silence'))
    }
    this.heardAt = polledAt
    this.failures = 0
    const response = polled.value
    this.options.deliveries.reconcileAll(response.unsettled ?? [])
    // serverNow is stamped when the cloud answers, after the hold, so the deadline runs from the answer.
    const msLeft = (expiresAt: number): number =>
      expiresAt - response.serverNow - (performance.now() - answeredAt)
    this.options.deliveries.deliverAll(response.deliveries, msLeft, outbox)
    return pollControl.obeyConnectorPollControl(
      response.control,
      this.options.random,
      this.options.signal
    )
  }
  readonly backoff = (failure: ConnectorFailure): Promise<null> =>
    pollControl.waitPollRetry(this.failures++, failure, this.options.random, this.options.signal)
}
