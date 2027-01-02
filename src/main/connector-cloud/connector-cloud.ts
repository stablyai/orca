// This host's link to the Orca Cloud connector, as whichever Orca account it is signed in to.
import { orcaCloudNeedsSignIn } from '#shared/bots/hosts/host-orca-sign-in'
import { listsTeams } from '#shared/connector-cloud-features'
import { connectorOutboundBody } from './connector-item-links'
import { previewTriggerOmissions } from './connector-trigger-preview'
import { connectorAccountName } from './connector-token-mint'
import type { z } from 'zod'
import type { ConnectorCloudStatus } from '#shared/bots/connectors/connector-cloud-status'
import {
  connectorStopNeedsSignIn,
  SIGNED_OUT,
  type ConnectorResult
} from './connector-cloud-request'
import { ConnectorPollClient } from './polling/connector-poll-client'
import { ConnectorAccountTransport, type ConnectorCallOptions } from './connector-transport'
import { ConnectorTurnEvents } from './connector-turn-events'
import { ConnectorReach } from './connector-reach'
import { connectorRefResolver, type ConnectorRefResolver } from './connector-ref-resolution'
import { postConnectorOutboxReply } from './connector-replies'
import type {
  ConnectorCloudFeature,
  ConnectorConversation
} from '#shared/connectors/connector-cloud-contract'
import { InviteWake } from './connector-invite-wake'
import { connectorBotListFacts, type ConnectorBotListFacts } from './connector-bot-list-facts'

export type { ConnectorCloudOptions } from './connector-cloud-options'
import type { ConnectorCloudOptions } from './connector-cloud-options'

export class ConnectorCloud {
  private connected = false
  private client: ConnectorPollClient | null = null
  // The client waiting to flush before it stops, since this machine stopped needing the connection.
  private settling: ConnectorPollClient | null = null
  // Calls that need the cloud to know this machine's bots before any has a connector.
  private readonly holds = { required: 0, provisional: 0 }
  private setupOnly = false
  private connectionWanted: boolean | null = null
  // The signed-in account's outbox: one owner per process, replaced only when another account signs in.
  private events: ConnectorTurnEvents | null = null
  // While a sign-out runs: the account it removes is still readable, and a refresh may even renew it.
  private signingOut = false
  // Why the cloud stopped the running client; null while it runs or none does.
  private clientStop: string | null = null
  private readonly reach = new ConnectorReach(() => this.options.onStatusChanged?.())
  // One token cache per account, shared by the poll and the bot calls.
  private transport: { account: string; transport: ConnectorAccountTransport } | null = null

  // The account the last sign-in hook saw, so a refresh of the same one is not a switch.
  private lastAccount: string | null
  /** The share list's wake: this desktop's own socket while no connector runs, else the connector's. */
  readonly invites: InviteWake

  constructor(private readonly options: ConnectorCloudOptions) {
    this.lastAccount = options.account()
    this.invites = new InviteWake({
      ...options,
      connectorRead: (path, schema, read) =>
        this.call(path, undefined, schema, { ...read, method: 'GET' }),
      account: () => this.activeAccount(),
      connectorHolds: () => this.holdsWake()
    })
  }

  private readonly accountListeners = new Set<(account: string | null) => void>()

  /** Hears each sign-out as it starts (null) and each account signed in after another, at once. */
  onAccountSwitched(listener: (account: string | null) => void): void {
    this.accountListeners.add(listener)
  }

  /** The signed-in Orca account the connector acts as, or null. */
  readonly signedInAccount = (): string | null => this.activeAccount()

  /** Whether a sign-out runs: its account is left already, though the profile names it to the end. */
  readonly isSigningOut = (): boolean => this.signingOut

  // The account the last sign-in hook saw (null signing out or fenced for quit), from memory: no profile read.
  readonly knownAccount = (): string | null => (this.options.isFenced() ? null : this.lastAccount)

  private noteAccount(): void {
    const account = this.signingOut ? null : this.options.account()
    if (account !== this.lastAccount) {
      this.lastAccount = account
      this.invites.stop()
      this.options.onAccountSwitched?.()
      if (account) {
        this.reach.accountSwitched()
      }
      this.accountListeners.forEach((listener) => listener(account))
    }
  }

  /** A sign-in completed (not a refresh), even as the same account: bot pictures owed may go again. */
  readonly signedIn = (): void => this.reach.back('signedIn')

  /** The poll answered (after its own outage or not), or a sign-in: a bot picture owed may go again. */
  readonly onBack: ConnectorReach['onBack'] = (listener) => this.reach.onBack(listener)

  /** From now on, hold the poll whenever an Orca account is signed in and the machine wants the connection. */
  connect(): void {
    if (this.connected) {
      return
    }
    this.connected = true
    this.options.machine.onHelloInputsChanged(() => this.helloInputsChanged())
    this.reconcile()
  }

  helloInputsChanged(): void {
    // A running client says the change first, so a last connector's removal reaches the cloud before it stops.
    this.client?.sayChanged()
    this.reconcile()
  }

  /**
   * Holds the connection while `run` needs the cloud to know this machine's bots, e.g. to set up a
   * bot's first Slack app: the cloud learns bots only from a hello. `attended`: a person waits for it.
   */
  async withConnection<T>(
    run: () => Promise<T>,
    { temporary = false, attended = false } = {}
  ): Promise<T> {
    const hold = temporary ? 'provisional' : 'required'
    this.holds[hold]++
    try {
      this.reconcile()
      await this.client?.helloTaken(attended)
      return await run()
    } finally {
      this.holds[hold]--
      this.reconcile()
    }
  }

  /** Which of these shares the cloud holds, waiting a short time for it to take them; signed out, none. */
  async sharesHeld(shareIds: readonly string[]): Promise<string[]> {
    this.reconcile()
    return (await this.client?.sharesHeld(shareIds)) ?? []
  }

  /** The desktop signed in, switched accounts or teams, or refreshed its sign-in. */
  accountChanged(): void {
    // A new sign-in may lift a stop the cloud made; a fresh client asks again.
    if (this.clientStop) {
      this.stopClient()
    }
    this.transport?.transport.forgetToken()
    this.noteAccount()
    this.reconcile()
    this.options.onAccountChanged?.()
    this.options.onStatusChanged?.()
  }

  /** Whether the cloud stopped the connection until this computer signs in to Orca again. */
  needsSignIn(): boolean {
    return connectorStopNeedsSignIn(this.clientStop)
  }

  readonly omittedTriggers = () => previewTriggerOmissions(this.options, this.cloudFeatures())

  /** What `bots.list` says of this connection. */
  botListFacts(): ConnectorBotListFacts {
    return connectorBotListFacts(this, this.reach.refusal)
  }

  /**
   * Signed out (or refused until it signs in again), a running poll that can't reach Orca Cloud, one
   * the cloud refuses with a reason for the owner, or fine.
   */
  status(): ConnectorCloudStatus {
    if (!this.activeAccount() || this.needsSignIn()) {
      return this.options.isFenced() ? 'unreachable' : 'signed-out'
    }
    if (!this.client) {
      return 'ok'
    }
    if (this.reach.unauthorized) {
      return 'needs-sign-in'
    }
    return this.reach.unreachable ? 'unreachable' : this.reach.refusal ? 'refused' : 'ok'
  }

  /** Just before the desktop signs out: stop now, and drop turn ends no other account can report. */
  signOutStarted(): void {
    this.signingOut = true
    this.noteAccount()
    this.stopClient()
    if (this.events) {
      this.events.clear()
      this.events = null
    } else {
      ConnectorTurnEvents.clearStored(this.options.userDataPath)
    }
    // What linked conversations' cards showed was this account's; a later sign-in starts afresh.
    this.options.machine.resetConversations?.()
    this.options.onStatusChanged?.()
  }

  /** Quit or relaunch: stop now; pending turn ends stay on disk for the next launch of this account. */
  fence(): void {
    this.client?.seam.flushSlackHolds()
    this.reconcile()
  }

  /** The sign-out ended, either way; a sign-in that finished meanwhile resumes here. */
  signOutFinished(): void {
    this.signingOut = false
    // A sign-in that finished meanwhile was seen as none: the account it left is taken up now.
    this.noteAccount()
    this.reconcile()
    this.options.onStatusChanged?.()
  }

  /** Where Orca Cloud's connector routes are, for a device that calls them with its own credential. */
  readonly origin = (): string => this.options.origin

  /** An authorized call as the signed-in account, polling or not; refused while signing out or quitting. */
  async call<TSchema extends z.ZodType>(
    path: string,
    body: unknown,
    schema: TSchema,
    options?: ConnectorCallOptions
  ): Promise<ConnectorResult<z.infer<TSchema>>> {
    const account = this.activeAccount()
    // The client running now, never one that replaced it by the time the answer comes.
    const { client } = this
    return account
      ? await this.transportFor(account).call(path, body, schema, {
          ...options,
          onBotMoved: client?.botMoved
        })
      : SIGNED_OUT
  }

  /** Reads a shares route as the signed-in account: see `InviteWake.readShares`. */
  readonly readShares: InviteWake['readShares'] = (...args) => this.invites.readShares(...args)

  // The one rule for who holds this install's wake object: a connector that runs or is wanted (even
  // before `connect`), else the invite socket. Both name `${account}:${machineId}`.
  private holdsWake(): boolean {
    const { required, provisional } = this.holds
    return (
      this.client !== null || required + provisional > 0 || this.options.machine.wantsConnection()
    )
  }

  // Agents' item links in what goes out, decided against this cloud's hello and the item numbers.
  private outbound(path: string, body: unknown): Promise<unknown> {
    return connectorOutboundBody(path, body, {
      cloudFeatures: this.cloudFeatures(),
      known: this.options.botItemNumbers ?? (async () => null)
    })
  }

  private activeAccount(): string | null {
    return this.signingOut || this.options.isFenced() ? null : this.options.account()
  }

  private transportFor(account: string): ConnectorAccountTransport {
    if (this.transport?.account !== account) {
      this.transport = {
        account,
        transport: new ConnectorAccountTransport(
          this.options.origin,
          this.options.mintFor(account),
          this.options.fetchImpl,
          Date.now,
          (path, body) => this.outbound(path, body)
        )
      }
    }
    return this.transport.transport
  }

  private reconcile(): void {
    if (!this.connected) {
      return
    }
    const account = this.activeAccount()
    const seam = this.options.machine.seam()
    if (account && this.events?.account !== account) {
      this.stopClient()
      // Pending turn ends belong to the previous account's threads; no other account may report them.
      this.events?.clear()
      this.events = new ConnectorTurnEvents(this.options.userDataPath, account, undefined, {
        journal: () => this.options.replyJournal?.() ?? null,
        onOwed: () => this.reconcile(),
        onRepliesSettled: this.options.onRepliesSettled,
        // This account's own transport, fenced at the wire: never another account's.
        post: async (body) =>
          this.activeAccount() === account
            ? await postConnectorOutboxReply(this.transportFor(account), body)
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
    const ongoing = this.holds.required > 0 || this.options.machine.wantsConnection()
    this.connectionWanted = ongoing || this.holds.provisional > 0
    const { events } = this
    const hasOwedEvents = (events?.owed ?? 0) > 0
    this.setupOnly &&= !ongoing
    // Turn ends left on disk by an earlier run still go up, even with no connector left; it then settles.
    if (!this.client && (this.connectionWanted || hasOwedEvents) && seam && account && events) {
      const client = new ConnectorPollClient({
        transport: this.reach.tracked(this.transportFor(account)),
        events,
        seam,
        machine: this.options.machine,
        onSharesChanged: () => this.invites.sharesChanged(),
        onRefillItemAsks: this.options.onRefillItemAsks,
        wakeSocketFactory: this.options.wakeSocketFactory,
        onHalt: (reason) => {
          if (this.client === client) {
            this.clientStop = reason
            if (this.needsSignIn()) {
              this.options.onStatusChanged?.()
            }
          }
        }
      })
      this.client = client
      this.setupOnly = !ongoing && !hasOwedEvents
      client.start()
    }
    // Quitting, signed out, or a connector holds the wake object: the invite socket closes.
    if (!account || this.holdsWake()) {
      this.invites.stop()
    }
    if (this.connectionWanted || !this.client) {
      this.settling = null
    } else if (this.setupOnly && this.client.idle && !events?.hasWorkBeyondSnapshot()) {
      events?.resetLive()
      this.stopClient()
    } else {
      this.settleThenStop(this.client)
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

  /** Use the last reconciliation so connector actions do not rescan bots and automations. */
  readonly isIdle = (): boolean =>
    this.connectionWanted === false && !this.client && (this.events?.owed ?? 0) === 0

  /** What the cloud's last hello answer listed; null until one arrives or while no client runs. */
  readonly cloudFeatures = (): ReadonlySet<string> | null => this.client?.cloudFeatures ?? null

  /** Whether the cloud hasn't answered yet and still can: not once it stopped this client for good. */
  readonly awaitsFirstAnswer = (): boolean =>
    this.cloudFeatures() === null &&
    this.clientStop === null &&
    !this.isIdle() &&
    !orcaCloudNeedsSignIn(this.status())

  /** Asks the cloud now what it offers, rather than at the next hello; false when it couldn't be asked. */
  readonly refreshCloudFeatures = async (): Promise<boolean> =>
    (await this.client?.sayAgain()) ?? false

  /** Whether this host currently holds an active connector hello. */
  readonly hasActiveHello = (): boolean => this.client?.hasActiveHello() === true

  /** The signed-in Orca account's name, as a mirrored Slack post names its author. */
  readonly orcaAccountName = (): string => connectorAccountName(this.options.userDataPath)

  /** Whether a rule's run can answer in its event's thread; an older cloud would bind none and drop the post. */
  readonly takesThreadReplies = (): boolean =>
    this.cloudFeatures()?.has('triggers.inThread' satisfies ConnectorCloudFeature) === true

  /** Rules and results name places by ref only once the cloud takes refs; null keeps the older names. */
  refResolver(): ConnectorRefResolver | null {
    const features = this.cloudFeatures()
    return features?.has('refs' satisfies ConnectorCloudFeature) &&
      features.has('actions' satisfies ConnectorCloudFeature)
      ? connectorRefResolver(
          this,
          new AbortController().signal,
          features.has('places' satisfies ConnectorCloudFeature),
          () => listsTeams(this.cloudFeatures())
        )
      : null
  }

  /** Rows were filled: send them with whatever client runs, or connect for them. */
  readonly repliesFilled = (): void => void this.events?.drainReplies()

  /** Whether a turn's end still waits for the cloud to take it, after a restart too. */
  readonly turnEndPending = (conversation: ConnectorConversation, turnId: number): boolean =>
    this.events?.turnEndPending(conversation, turnId) ?? false

  /** Whether any reply or turn-end for `conversation` still waits for the cloud to take it. */
  readonly replyOrTurnEndPending = (conversation: {
    source: string
    externalId: string
  }): boolean => this.events?.replyOrTurnEndPending(conversation) ?? false

  /** Delivery ids of replies refused as invalid under the current hello. */
  readonly setAsideReplyIds = (): readonly string[] => this.events?.setAsideReplyIds() ?? []

  /** Null while no client runs: signed out, no bot the cloud can reach, or Orca quitting. */
  reply(
    ...args: Parameters<ConnectorPollClient['reply']>
  ): ReturnType<ConnectorPollClient['reply']> | null {
    return this.client?.reply(...args) ?? null
  }

  /** Null while no client runs: signed out, no bot the cloud can reach, or Orca quitting. */
  postAsBot(
    ...args: Parameters<ConnectorPollClient['postAsBot']>
  ): ReturnType<ConnectorPollClient['postAsBot']> | null {
    return this.client?.postAsBot(...args) ?? null
  }

  private stopClient(): void {
    const neededSignIn = this.needsSignIn()
    this.client?.stop()
    this.client = null
    this.clientStop = null
    this.settling = null
    if (neededSignIn) {
      this.options.onStatusChanged?.()
    }
    this.reach.stopped()
  }
}
