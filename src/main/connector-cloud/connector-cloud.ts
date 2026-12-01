// This host's link to the Orca Cloud connector, as whichever Orca account it is signed in to.
import { connectorAccountName } from './connector-token-mint'
import type { z } from 'zod'
import type { ConnectorCloudStatus } from '../../shared/bots/connector-cloud-status'
import {
  connectorStopNeedsSignIn,
  SIGNED_OUT,
  type ConnectorResult
} from './connector-cloud-request'
import type { ConnectorPollClient } from './connector-poll-client'
import { ConnectorAccountTransport, type ConnectorCallOptions } from './connector-transport'
import { ConnectorTurnEvents } from './connector-turn-events'
import { ConnectorReach } from './connector-reach'
import { connectorRefResolver, type ConnectorRefResolver } from './connector-ref-resolution'
import type {
  ConnectorCloudFeature,
  ConnectorConversation
} from '../../shared/connectors/connector-cloud-contract'
import {
  connectorBotListFacts,
  connectorCloudStatus,
  type ConnectorBotListFacts
} from './connector-bot-list-facts'
import { ConnectorProfileWork } from './connector-profile-work'
import { ConnectorCloudConnection } from './connector-cloud-connection'
// Past this, a held call goes ahead without the hello and gets the cloud's own refusal.
const HOLD_HELLO_WAIT_MS = 10_000
export type { ConnectorCloudOptions } from './connector-cloud-options'
import type { ConnectorCloudOptions } from './connector-cloud-options'
export class ConnectorCloud {
  // While a sign-out runs: the account it removes is still readable, and a refresh may even renew it.
  private signingOut = false
  private readonly reach = new ConnectorReach(() => this.options.onStatusChanged?.())
  // One token cache per account, shared by the poll and the bot calls.
  private transport: { account: string; transport: ConnectorAccountTransport } | null = null
  // The account the last sign-in hook saw, so a refresh of the same one is not a switch.
  private lastAccount: string | null
  private readonly profileWork = new ConnectorProfileWork()
  private readonly connection: ConnectorCloudConnection
  async pauseForProfileSwitch(): Promise<(profileChanged?: boolean) => void> {
    this.profileWork.hold()
    const client = this.connection.client
    const transport = this.transport?.transport
    this.connection.stopClient()
    this.transport = null
    const resume = (profileChanged = false): void => {
      this.profileWork.resume()
      if (profileChanged) {
        this.options.machine.resetConversations?.()
      }
      this.accountChanged()
    }
    try {
      await this.profileWork.settle([
        transport?.retire(),
        client?.stopAndDrain(),
        ConnectorTurnEvents.settled()
      ])
      return resume
    } catch (error) {
      resume()
      throw error
    }
  }
  constructor(private readonly options: ConnectorCloudOptions) {
    this.lastAccount = options.account()
    this.connection = new ConnectorCloudConnection(options, {
      activeAccount: () => this.activeAccount(),
      transportFor: (account) => this.transportFor(account),
      needsSignIn: () => this.needsSignIn(),
      reach: this.reach
    })
  }
  /** The signed-in Orca account the connector acts as, or null. */
  signedInAccount(): string | null {
    return this.activeAccount()
  }
  // The account the last sign-in hook saw (null signing out or fenced for quit), from memory: no profile read.
  readonly knownAccount = (): string | null =>
    this.profileWork.paused || this.options.isFenced() ? null : this.lastAccount
  private noteAccount(): void {
    const account = this.signingOut ? null : this.options.account()
    if (account !== this.lastAccount) {
      this.lastAccount = account
      this.options.onAccountSwitched?.()
      if (account) {
        this.reach.accountSwitched()
      }
    }
  }
  /** A sign-in completed (not a refresh), even as the same account: bot pictures owed may go again. */
  readonly signedIn = (): void => this.reach.back('signedIn')
  /** The poll answered (after its own outage or not), or a sign-in: a bot picture owed may go again. */
  readonly onBack: ConnectorReach['onBack'] = (listener) => this.reach.onBack(listener)
  /** From now on, hold the poll whenever an Orca account is signed in and the machine wants the connection. */
  connect(): void {
    if (this.connection.connected) {
      return
    }
    this.connection.connected = true
    this.options.machine.onHelloInputsChanged(() => this.helloInputsChanged())
    this.connection.reconcile()
  }
  helloInputsChanged(): void {
    // A running client says the change first, so a last connector's removal reaches the cloud before it stops.
    this.connection.client?.sayChanged()
    this.connection.reconcile()
  }
  /**
   * Holds the connection while `run` needs the cloud to know this machine's bots, e.g. to set up a
   * bot's first Slack app: the cloud learns bots only from a hello.
   */
  async withConnection<T>(run: () => Promise<T>): Promise<T> {
    this.connection.holds++
    try {
      this.connection.reconcile()
      if (this.connection.client) {
        const waited = new AbortController()
        const timer = setTimeout(() => waited.abort(), HOLD_HELLO_WAIT_MS)
        await this.connection.client.helloTaken(waited.signal)
        clearTimeout(timer)
      }
      return await this.profileWork.run(run)
    } finally {
      this.connection.holds--
      this.connection.reconcile()
    }
  }
  /** The desktop signed in, switched accounts or refreshed its sign-in. */
  accountChanged(): void {
    if (this.profileWork.paused) {
      return
    }
    // A new sign-in may lift a stop the cloud made; a fresh client asks again.
    if (this.connection.clientStop) {
      this.connection.stopClient()
    }
    this.noteAccount()
    this.connection.reconcile()
    this.options.onStatusChanged?.()
  }
  /** Whether the cloud stopped the connection until this computer signs in to Orca again. */
  needsSignIn(): boolean {
    return connectorStopNeedsSignIn(this.connection.clientStop)
  }
  /** What `bots.list` says of this connection. */
  botListFacts(): ConnectorBotListFacts {
    return connectorBotListFacts(
      this.status(),
      this.cloudFeatures(),
      this.needsSignIn(),
      this.reach.refusal
    )
  }
  /**
   * Signed out (or refused until it signs in again), a running poll that can't reach Orca Cloud, one
   * the cloud refuses with a reason for the owner, or fine.
   */
  status(): ConnectorCloudStatus {
    return connectorCloudStatus(
      this.activeAccount(),
      this.needsSignIn(),
      this.connection.client !== null,
      this.reach
    )
  }
  /** Just before the desktop signs out: stop now, and drop turn ends no other account can report. */
  signOutStarted(): void {
    this.signingOut = true
    this.noteAccount()
    this.connection.stopClient()
    if (this.connection.events) {
      this.connection.events.clear()
      this.connection.events = null
    } else {
      ConnectorTurnEvents.clearStored(this.options.userDataPath)
    }
    // What linked conversations' cards showed was this account's; a later sign-in starts afresh.
    this.options.machine.resetConversations?.()
    this.options.onStatusChanged?.()
  }
  /** Quit or relaunch: stop now; pending turn ends stay on disk for the next launch of this account. */
  fence(): void {
    this.connection.reconcile()
  }
  /** The sign-out ended, either way; a sign-in that finished meanwhile resumes here. */
  signOutFinished(): void {
    this.signingOut = false
    // A sign-in that finished meanwhile was seen as none: the account it left is taken up now.
    this.noteAccount()
    this.connection.reconcile()
    this.options.onStatusChanged?.()
  }
  /** An authorized call as the signed-in account, polling or not; refused while signing out or quitting. */
  async call<TSchema extends z.ZodType>(
    path: string,
    body: unknown,
    schema: TSchema,
    options?: ConnectorCallOptions
  ): Promise<ConnectorResult<z.infer<TSchema>>> {
    const account = this.activeAccount()
    return account ? await this.transportFor(account).call(path, body, schema, options) : SIGNED_OUT
  }
  private activeAccount(): string | null {
    return this.profileWork.paused || this.signingOut || this.options.isFenced()
      ? null
      : this.options.account()
  }
  private transportFor(account: string): ConnectorAccountTransport {
    if (this.transport?.account !== account) {
      this.transport = {
        account,
        transport: new ConnectorAccountTransport(
          this.options.origin,
          this.options.mintFor(account),
          this.options.fetchImpl
        )
      }
    }
    return this.transport.transport
  }
  /** What the cloud's last hello answer listed; null until one arrives or while no client runs. */
  cloudFeatures(): ReadonlySet<string> | null {
    return this.connection.client?.cloudFeatures ?? null
  }
  /** The signed-in Orca account's name, as a mirrored Slack post names its author. */
  orcaAccountName(): string {
    return connectorAccountName(this.options.userDataPath)
  }
  /** Whether a rule's run can answer in its event's thread; an older cloud would bind none and drop the post. */
  takesThreadReplies(): boolean {
    return this.cloudFeatures()?.has('triggers.inThread' satisfies ConnectorCloudFeature) === true
  }
  /** Rules and results name places by ref only once the cloud takes refs; null keeps the older names. */
  refResolver(): ConnectorRefResolver | null {
    const features = this.cloudFeatures()
    return features?.has('refs' satisfies ConnectorCloudFeature) &&
      features.has('actions' satisfies ConnectorCloudFeature)
      ? connectorRefResolver(
          this,
          new AbortController().signal,
          features.has('places' satisfies ConnectorCloudFeature)
        )
      : null
  }
  /** Rows were filled: send them with whatever client runs, or connect for them. */
  repliesFilled(): void {
    void this.connection.events?.drainReplies()
  }
  /** Whether a turn's end still waits for the cloud to take it, after a restart too. */
  turnEndPending(conversation: ConnectorConversation, turnId: number): boolean {
    return this.connection.events?.turnEndPending(conversation, turnId) ?? false
  }
  /** Null while no client runs: signed out, no bot the cloud can reach, or Orca quitting. */
  reply(
    ...args: Parameters<ConnectorPollClient['reply']>
  ): ReturnType<ConnectorPollClient['reply']> | null {
    return this.connection.client?.reply(...args) ?? null
  }
  postAsBot(
    ...args: Parameters<ConnectorPollClient['postAsBot']>
  ): ReturnType<ConnectorPollClient['postAsBot']> | null {
    return this.connection.client?.postAsBot(...args) ?? null
  }
}
