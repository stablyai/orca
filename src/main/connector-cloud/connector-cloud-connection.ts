import { ConnectorPollClient } from './connector-poll-client'
import { ConnectorTurnEvents } from './connector-turn-events'
import { postConnectorOutboxReply } from './connector-replies'
import { SIGNED_OUT } from './connector-cloud-request'
import type { ConnectorCloudOptions } from './connector-cloud-options'
import type { ConnectorAccountTransport } from './connector-transport'
import type { ConnectorReach } from './connector-reach'

/** Owns the live poll and account outbox independently of the host's profile admission fence. */
export class ConnectorCloudConnection {
  connected = false
  client: ConnectorPollClient | null = null
  // The client waiting to flush before it stops, since this machine stopped needing the connection.
  private settling: ConnectorPollClient | null = null
  // Calls that need the cloud to know this machine's bots before any has a connector.
  holds = 0
  // The signed-in account's outbox: one owner per process, replaced only when another account signs in.
  events: ConnectorTurnEvents | null = null
  // Why the cloud stopped the running client; null while it runs or none does.
  clientStop: string | null = null

  constructor(
    private readonly options: ConnectorCloudOptions,
    private readonly host: {
      activeAccount: () => string | null
      transportFor: (account: string) => ConnectorAccountTransport
      needsSignIn: () => boolean
      reach: ConnectorReach
    }
  ) {}

  reconcile(): void {
    if (!this.connected) {
      return
    }
    const account = this.host.activeAccount()
    const seam = this.options.machine.seam()
    if (account && this.events?.account !== account) {
      this.stopClient()
      // Pending turn ends belong to the previous account's threads; no other account may report them.
      this.events?.clear()
      this.events = new ConnectorTurnEvents(this.options.userDataPath, account, undefined, {
        journal: () => this.options.replyJournal?.() ?? null,
        onOwed: () => this.reconcile(),
        // This account's own transport, fenced at the wire: never another account's.
        post: async (body) =>
          this.host.activeAccount() === account
            ? await postConnectorOutboxReply(this.host.transportFor(account), body)
            : SIGNED_OUT,
        hostName: () => this.options.machine.hostName()
      })
      this.options.machine.resetConversations?.()
      // Rows a quit left filled and unsent: counting them is reason enough to connect.
      void this.events.drainReplies()
    }
    if (this.client && (this.client.seam !== seam || !account)) {
      this.stopClient()
    }
    const wanted = this.holds > 0 || this.options.machine.wantsConnection()
    const { events } = this
    // Turn ends left on disk by an earlier run still go up, even with no connector left; it then settles.
    if (!this.client && (wanted || (events?.owed ?? 0) > 0) && seam && account && events) {
      const client = new ConnectorPollClient({
        transport: this.host.reach.tracked(this.host.transportFor(account)),
        events,
        seam,
        machine: this.options.machine,
        onHalt: (reason) => {
          if (this.client === client) {
            this.clientStop = reason
            if (this.host.needsSignIn()) {
              this.options.onStatusChanged?.()
            }
          }
        }
      })
      this.client = client
      client.start()
    }
    if (this.client && !wanted) {
      this.settleThenStop(this.client)
    } else {
      this.settling = null
    }
  }
  /** Acks, events, posts and the hello saying what changed all reach the cloud before the client stops. */
  private settleThenStop(client: ConnectorPollClient): void {
    if (this.settling === client) {
      return
    }
    this.settling = client
    void client.settled().then(() => {
      // Wanted again meanwhile, or already replaced.
      if (this.settling === client && this.client === client) {
        this.stopClient()
      }
    })
  }
  stopClient(): void {
    const neededSignIn = this.host.needsSignIn()
    this.client?.stop()
    this.client = null
    this.clientStop = null
    this.settling = null
    if (neededSignIn) {
      this.options.onStatusChanged?.()
    }
    this.host.reach.stopped()
  }
}
