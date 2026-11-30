import { connectorAccountName } from './connector-token-mint'
import type { z } from 'zod'
import type { ConnectorCloudStatus } from '../../shared/bots/connector-cloud-status'
import {
  connectorStopNeedsSignIn,
  SIGNED_OUT,
  type ConnectorResult
} from './connector-cloud-request'
import { ConnectorPollClient } from './connector-poll-client'
import { ConnectorAccountTransport, type ConnectorCallOptions } from './connector-transport'
import { ConnectorTurnEvents } from './connector-turn-events'
import { ConnectorReach } from './connector-reach'
import { connectorRefResolver, type ConnectorRefResolver } from './connector-ref-resolution'
import { postConnectorOutboxReply } from './connector-replies'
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
const HOLD_HELLO_WAIT_MS = 10_000
export type { ConnectorCloudOptions } from './connector-cloud-options'
import type { ConnectorCloudOptions } from './connector-cloud-options'
export class ConnectorCloud {
  private connected = false
  private client: ConnectorPollClient | null = null
  private settling: ConnectorPollClient | null = null
  private holds = 0
  private events: ConnectorTurnEvents | null = null
  private signingOut = false
  private clientStop: string | null = null
  private readonly reach = new ConnectorReach(() => this.options.onStatusChanged?.())
  private transport: { account: string; transport: ConnectorAccountTransport } | null = null
  private lastAccount: string | null
  private readonly profileWork = new ConnectorProfileWork()
  async pauseForProfileSwitch(): Promise<(profileChanged?: boolean) => void> {
    this.profileWork.hold()
    const client = this.client
    const transport = this.transport?.transport
    this.stopClient()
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
  }
  signedInAccount(): string | null {
    return this.activeAccount()
  }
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
  readonly signedIn = (): void => this.reach.back('signedIn')
  readonly onBack: ConnectorReach['onBack'] = (listener) => this.reach.onBack(listener)
  connect(): void {
    if (this.connected) {
      return
    }
    this.connected = true
    this.options.machine.onHelloInputsChanged(() => this.helloInputsChanged())
    this.reconcile()
  }
  helloInputsChanged(): void {
    this.client?.sayChanged()
    this.reconcile()
  }
  async withConnection<T>(run: () => Promise<T>): Promise<T> {
    this.holds++
    try {
      this.reconcile()
      if (this.client) {
        const waited = new AbortController()
        const timer = setTimeout(() => waited.abort(), HOLD_HELLO_WAIT_MS)
        await this.client.helloTaken(waited.signal)
        clearTimeout(timer)
      }
      return await this.profileWork.run(run)
    } finally {
      this.holds--
      this.reconcile()
    }
  }
  accountChanged(): void {
    if (this.profileWork.paused) {
      return
    }
    if (this.clientStop) {
      this.stopClient()
    }
    this.noteAccount()
    this.reconcile()
    this.options.onStatusChanged?.()
  }
  needsSignIn(): boolean {
    return connectorStopNeedsSignIn(this.clientStop)
  }
  botListFacts(): ConnectorBotListFacts {
    return connectorBotListFacts(
      this.status(),
      this.cloudFeatures(),
      this.needsSignIn(),
      this.reach.refusal
    )
  }
  status(): ConnectorCloudStatus {
    return connectorCloudStatus(
      this.activeAccount(),
      this.needsSignIn(),
      this.client !== null,
      this.reach
    )
  }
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
    this.options.machine.resetConversations?.()
    this.options.onStatusChanged?.()
  }
  fence(): void {
    this.reconcile()
  }
  signOutFinished(): void {
    this.signingOut = false
    this.noteAccount()
    this.reconcile()
    this.options.onStatusChanged?.()
  }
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
  private reconcile(): void {
    if (!this.connected) {
      return
    }
    const account = this.activeAccount()
    const seam = this.options.machine.seam()
    if (account && this.events?.account !== account) {
      this.stopClient()
      this.events?.clear()
      this.events = new ConnectorTurnEvents(this.options.userDataPath, account, undefined, {
        journal: () => this.options.replyJournal?.() ?? null,
        onOwed: () => this.reconcile(),
        post: async (body) =>
          this.activeAccount() === account
            ? await postConnectorOutboxReply(this.transportFor(account), body)
            : SIGNED_OUT,
        hostName: () => this.options.machine.hostName()
      })
      this.options.machine.resetConversations?.()
      void this.events.drainReplies()
    }
    if (this.client && (this.client.seam !== seam || !account)) {
      this.stopClient()
    }
    const wanted = this.holds > 0 || this.options.machine.wantsConnection()
    const { events } = this
    if (!this.client && (wanted || (events?.owed ?? 0) > 0) && seam && account && events) {
      const client = new ConnectorPollClient({
        transport: this.reach.tracked(this.transportFor(account)),
        events,
        seam,
        machine: this.options.machine,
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
      client.start()
    }
    if (this.client && !wanted) {
      this.settleThenStop(this.client)
    } else {
      this.settling = null
    }
  }
  private settleThenStop(client: ConnectorPollClient): void {
    if (this.settling === client) {
      return
    }
    this.settling = client
    void client.settled().then(() => {
      if (this.settling === client && this.client === client) {
        this.stopClient()
      }
    })
  }
  cloudFeatures(): ReadonlySet<string> | null {
    return this.client?.cloudFeatures ?? null
  }
  orcaAccountName(): string {
    return connectorAccountName(this.options.userDataPath)
  }
  takesThreadReplies(): boolean {
    return this.cloudFeatures()?.has('triggers.inThread' satisfies ConnectorCloudFeature) === true
  }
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
  repliesFilled(): void {
    void this.events?.drainReplies()
  }
  turnEndPending(conversation: ConnectorConversation, turnId: number): boolean {
    return this.events?.turnEndPending(conversation, turnId) ?? false
  }
  reply(
    ...args: Parameters<ConnectorPollClient['reply']>
  ): ReturnType<ConnectorPollClient['reply']> | null {
    return this.client?.reply(...args) ?? null
  }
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
