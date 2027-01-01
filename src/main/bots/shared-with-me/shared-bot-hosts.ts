// The agents shared with this Orca account: found on Orca Cloud, paired over Orca Relay, and reached by
// the window as hosts of their own. A message to a host that is away is held in Orca Cloud.
import type { SharedBotHostFailures } from './shared-bot-host-failures'
import {
  SHARED_HOSTS_HOLD_WHILE_AWAY,
  type SharedBotHostsState
} from '#shared/bots/shared-with-me/shared-bot-hosts'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RpcResponse } from '#shared/remote-runtime/rpc/rpc-response-shape'
import {
  endSharedBotHostConnections,
  sharedBotHostLink,
  type SharedBotHostLink
} from './shared-bot-host-link'
import { sharedBotReachView } from './shared-bot-reach-view'
import {
  newSharedBotHostEntry,
  SharedBotHostStore,
  type SharedBotHostEntry
} from './shared-bot-host-store'
import {
  applySharedBotMine,
  setSharedBotHostSidebarOrder,
  sharedBotRequests,
  usableHere
} from './shared-bot-mine-apply'
import { SharedBotHeldSends } from './shared-bot-held-sends'
import { sharedBotUnshared } from './shared-bot-host-answers'
import { SharedBotOwnersLeft } from './shared-bot-owners-left'
import { callHoldingHost } from './shared-bot-held-call'
import type { MineShare } from './shared-bot-pairing'
import { SerialRerun } from '#shared/concurrency/serial-rerun'
import { CloudSharesSupport, type SharedBotsCloud } from './shared-bots-cloud'
import { SharedBotOfferWaits } from './shared-bot-offer-waits'
import { SharedBotPhoneGrants } from './shared-bot-phone-grants'
import { SharedBotReadPace, type SharedBotReadPaceDeps } from './shared-bot-read-pace'
import { hasRelayCredential } from './shared-bot-host-key'

// How long a call on a dropped link waits for the share list to say whether it was a revoke.
const SHARES_LIST_WAIT_MS = 5000
// A host may close a connection before the cloud has heard that the share ended: read once more by then.
const DROP_READ_AGAIN_MS = 3000

export type SharedBotHostsDeps = Partial<Pick<SharedBotReadPaceDeps, 'invites' | 'random'>> & {
  userDataPath: string
  cloud: () => SharedBotsCloud | null
  /** The signed-in Orca account the cloud is read as; null signed out. */
  account: () => string | null
  /** Only shares kept for `account` are listed or reached, whatever the file holds. */
  onlyAccount?: boolean
  /** Orca Cloud's connector origin, for this computer's phones; null without a cloud. */
  connectorOrigin?: () => string | null
  publish: (state: SharedBotHostsState) => void
  failures?: SharedBotHostFailures
  now?: () => number
}

export class SharedBotHosts {
  readonly store: SharedBotHostStore
  private readonly links = new Map<string, SharedBotHostLink>()
  // Null until the cloud first answers: every kept share is listed meanwhile, none dropped.
  protected shares: Map<string, MineShare> | null = null
  private sharesAccount: string | null = null
  readonly held: SharedBotHeldSends
  private readonly reads = new SerialRerun((applied) => this.readMine(applied), SHARES_LIST_WAIT_MS)
  private readonly pace: SharedBotReadPace
  readonly offerWaits = new SharedBotOfferWaits()
  private readonly now: () => number
  private readonly ownersLeft: SharedBotOwnersLeft
  private loaded: Promise<void> | null = null
  private stopped = false
  private dropRead: ReturnType<typeof setTimeout> | undefined
  private closingBatch = 0
  private readonly sharing = new CloudSharesSupport(() => this.deps.account())
  /** This computer's phones' keys to the shared agents. */
  readonly phones: SharedBotPhoneGrants

  constructor(private readonly deps: SharedBotHostsDeps) {
    this.store = new SharedBotHostStore(
      deps.userDataPath,
      deps.onlyAccount ? deps.account : undefined
    )
    this.now = deps.now ?? Date.now
    this.ownersLeft = new SharedBotOwnersLeft(this.now, this.store)
    this.held = new SharedBotHeldSends({
      store: this.store,
      cloud: deps.cloud,
      now: this.now,
      changed: () => {
        this.publish()
        void this.refresh()
      }
    })
    this.phones = new SharedBotPhoneGrants({
      store: this.store,
      listed: () => this.listed(),
      reach: (entry) => this.reach(entry),
      request: (entry, method, params) => this.linkFor(entry).request(method, params),
      account: () => deps.account(),
      origin: () => deps.connectorOrigin?.() ?? null,
      requests: () => this.state().requests ?? [],
      answer: (shareId, accept) => (accept ? this.accept(shareId) : this.decline(shareId))
    })
    this.pace = new SharedBotReadPace({
      ...deps,
      now: this.now,
      read: () => void this.refresh(),
      nextReadMs: (woken) => this.offerWaits.nextReadMs(this.listed(), this.readState, woken)
    })
  }

  // What sets the read pace for one entry: pairing, away or holding a message reads sooner.
  private readonly readState = (entry: SharedBotHostEntry) => ({
    link: this.linkFor(entry).current(),
    waiting: entry.held.some((held) => this.held.isWaiting(held))
  })

  /** The kept shares are loaded, so `views` lists them. */
  ready(): Promise<void> {
    return (this.loaded ??= this.store.load())
  }

  /** Follows the cloud's list once `before` (work on the kept shares) settles, unless stopped by then. */
  start(before: Promise<unknown> = Promise.resolve()): void {
    this.stopped = false
    void before
      .catch(() => {})
      .then(() => {
        if (!this.stopped) {
          this.pace.start()
          void this.refresh()
        }
      })
  }

  /** Nothing reads or applies the cloud's list after this, a read already out included: quitting
   *  must never change the kept shares. */
  stop(): void {
    this.stopped = true
    this.pace.stop()
    this.offerWaits.clearBackoff()
    this.links.forEach((link) => link.close())
    this.links.clear()
    // Closing a link is a drop too.
    clearTimeout(this.dropRead)
    // As an ended share's: its host's connections go even where no link was made here.
    this.store.list().forEach((entry) => endSharedBotHostConnections(entry.environmentId))
    void this.store.flushed()
  }

  /** Every change to the kept shares so far is on disk. */
  flushed(): Promise<void> {
    return this.store.flushed()
  }

  state(): SharedBotHostsState {
    const requests = sharedBotRequests(this.store, this.currentShares())
    return { hosts: this.views(), sharing: this.sharing.value, requests }
  }

  views(): SharedBotHostsState['hosts'] {
    const shares = this.currentShares()
    return [
      ...this.listed().map((entry) => ({
        ...sharedBotReachView(entry, shares?.get(entry.shareId), this.linkFor(entry), this),
        ...this.ownersLeft.leaving(entry.environmentId)
      })),
      ...(this.ownersLeftHere()?.views() ?? [])
    ]
  }

  /** Null from the moment another account is signed in, before what is kept for the last one goes. */
  private ownersLeftHere(): SharedBotOwnersLeft | null {
    return this.currentShares() ? this.ownersLeft : null
  }

  /** The user removes an ended agent that is still shown; false when it isn't one. */
  removeEnded(environmentId: string): boolean {
    const removed = this.ownersLeft.dismiss(environmentId)
    if (removed) {
      this.publish()
    }
    return removed
  }

  /** Saves this viewer's sidebar order for a shared agent, one that ended included; null when unknown. */
  setSidebarOrder(environmentId: string, sidebarOrder: number): 'unchanged' | 'changed' | null {
    return (
      setSharedBotHostSidebarOrder(this.store, environmentId, sidebarOrder) ??
      this.ownersLeftHere()?.place(environmentId, sidebarOrder) ??
      null
    )
  }

  /** A host's own answer to a call the paired path took to it. */
  noteAnswer(environmentId: string, method: string, response: RuntimeRpcResponse<unknown>): void {
    if (this.ownersLeft.hear(environmentId, method, response)) {
      this.publish()
    }
  }

  /** The user opened the agent or is sending to it: a refused host is dialed now, not after its wait. */
  dialHeldNow(environmentId: string): void {
    const entry = this.entryFor(environmentId)
    if (entry) {
      this.linkFor(entry).dialHeldNow()
    }
  }

  /** The kept shares, but for those the cloud's last answer no longer lists. */
  listed(among = this.store.list()): SharedBotHostEntry[] {
    const shares = this.currentShares()
    return this.store.readable(among).filter((entry) => shares?.has(entry.shareId) ?? true)
  }

  /** Reads the account's shares, follows each one's pairing, and schedules the next read. One read
   *  at a time: one asked for meanwhile runs once after it, so no older answer lands last. */
  refresh(): Promise<void> {
    // A sign-out or switch hides sharing now, not after a read still out for the last account.
    this.sharing.forgetIfSwitched(this.onAccountSwitched)
    return this.reads.start()
  }

  /** The entry and its link, or null once its share is gone. A link that dropped may be a revoke,
   *  so the cloud read that started lands first. */
  private async reachShared(environmentId: string) {
    const entry = this.entryFor(environmentId)
    const link = entry && (await this.reach(entry))
    if (link && link !== 'live') {
      await this.settled()
    }
    return entry && link && this.entryFor(environmentId) ? { entry, link } : null
  }

  private async readMine(applied: () => void): Promise<void> {
    await this.ready()
    this.pace.began()
    const read = this.held.beginRead()
    const wait = this.offerWaits.take()
    const account = this.deps.account()
    const answer = this.stopped
      ? null
      : await this.sharing.read(this.deps.cloud(), this.onAccountSwitched, wait)
    if (this.stopped) {
      applied()
      return
    }
    // Signed out: the account's shares, keys and links go with it. Any other failure keeps them.
    const shares = this.deps.account() === account ? this.sharing.sharesIn(answer) : null
    if (shares) {
      this.applyMine(shares, read, account)
    }
    applied()
    if (shares) {
      await Promise.all(this.listed().map((entry) => this.advance(entry)))
    }
    this.offerWaits.settled(wait)
    this.publish()
    this.pace.settled(answer?.ok === true)
  }

  /**
   * A call its share answers here, before the paired path sends it: a share the owner ended, or, while
   * held sends are on, a message held for a host that is away. Null sends it as any paired call.
   */
  async answerHere(
    environmentId: string,
    method: string,
    params: unknown,
    send: (method: string, params: unknown) => Promise<RpcResponse>
  ): Promise<RuntimeRpcResponse<unknown> | null> {
    await this.ready()
    const entry = this.entryFor(environmentId)
    if (!entry) {
      return this.unsharedAnswer(environmentId, method)
    }
    if (method === 'agentSession.send') {
      this.linkFor(entry).dialHeldNow()
    }
    return SHARED_HOSTS_HOLD_WHILE_AWAY
      ? this.callHolding(environmentId, method, params, send)
      : null
  }

  /** A call to a share the owner ended: never an unknown host, and never sent. */
  async endedAnswer(
    environmentId: string,
    method: string
  ): Promise<RuntimeRpcResponse<unknown> | null> {
    await this.ready()
    return this.entryFor(environmentId) ? null : this.unsharedAnswer(environmentId, method)
  }

  private unsharedAnswer(environmentId: string, method: string) {
    return this.store.wasRemoved(environmentId)
      ? sharedBotUnshared(method, this.ownersLeftHere()?.reasonOf(environmentId))
      : null
  }

  private async callHolding(
    environmentId: string,
    method: string,
    params: unknown,
    send: (method: string, params: unknown) => Promise<RpcResponse>
  ): Promise<RuntimeRpcResponse<unknown>> {
    const reached = await this.reachShared(environmentId)
    if (!reached) {
      return sharedBotUnshared(method, this.ownersLeftHere()?.reasonOf(environmentId))
    }
    return callHoldingHost(this.held, reached.entry, reached.link, method, params, send)
  }

  /** Sends a held message the host refused again; false when it isn't one, or wasn't held. */
  async sendAgain(environmentId: string, clientMessageId: string): Promise<boolean> {
    await this.ready()
    const entry = this.entryFor(environmentId)
    return entry ? this.held.sendAgain(entry, clientMessageId) : false
  }

  /** Applies the cloud's list: the kept shares it no longer lists are removed. */
  private applyMine(shares: readonly MineShare[], read: number, account: string | null): void {
    // Signed out, an empty list says nothing of why.
    if (account !== null) {
      const listed = new Set(shares.map((share) => share.shareId))
      this.listed()
        .filter((entry) => !listed.has(entry.shareId))
        .forEach((entry) =>
          this.ownersLeft.shareEnded(entry, this.currentShares()?.get(entry.shareId))
        )
    }
    this.ownersLeft.sharedAgain(shares)
    this.shares = this.offerWaits.applyMine(this.shares, shares)
    this.sharesAccount = account
    const { store, held, closeLink } = this
    applySharedBotMine({ store, held, closeLink }, shares, read, account)
  }

  // Its host's connections go even where no link was made here (the window's calls open them too).
  private readonly closeLink = (shareId: string): void => {
    const link = this.links.get(shareId)
    if (link) {
      link.close()
      this.links.delete(shareId)
      return
    }
    const environmentId = this.store.get(shareId)?.environmentId
    if (environmentId) {
      endSharedBotHostConnections(environmentId)
    }
  }

  /** Removes, without asking the cloud, what is kept for an account other than `account`; null, all. */
  async leaveOtherAccounts(account: string | null): Promise<void> {
    if (account === null || account !== this.sharesAccount) {
      this.ownersLeft.clear()
    }
    this.shares = null
    this.sharesAccount = null
    await this.ready()
    const others = this.store.keptForOthers(account)
    if (others.size > 0) {
      const environmentIds: string[] = []
      // Detach all retiring links before closing any transport so close diagnostics do not fan out across them.
      this.closingBatch += 1
      try {
        for (const entry of this.store.list()) {
          const { shareId } = entry
          if (others.has(shareId)) {
            const link = this.links.get(shareId)
            if (link) {
              link.detach()
              this.links.delete(shareId)
            }
            environmentIds.push(entry.environmentId)
          }
        }
      } finally {
        this.closingBatch -= 1
      }
      for (const environmentId of environmentIds) {
        endSharedBotHostConnections(environmentId)
      }
      this.store.remove(others)
    }
    this.offerWaits.clearBackoff()
    this.shares = null
    this.sharesAccount = null
    this.sharing.forgetIfSwitched(() => {})
  }

  /** Accept: keeps the share and runs its accept and pairing; false when it isn't offered now. */
  async accept(shareId: string): Promise<boolean> {
    await this.ready()
    const share = this.currentShares()?.get(shareId)
    // Declined here, it stays declined: the cloud may list it until it hears, or never (an older cloud).
    // Another build's entry for it (or a file this build can't read) is that build's to answer.
    if (!share || !usableHere(this.store, shareId) || this.store.hasUnread(shareId)) {
      return false
    }
    this.offerWaits.resetBackoff(shareId)
    const account = this.deps.account() ?? undefined
    this.store.put(
      this.store.get(shareId) ?? { ...newSharedBotHostEntry(share), account, placedAt: this.now() }
    )
    await this.refresh()
    return true
  }

  /** Decline: kept, so it is never offered again, and told to the cloud for the owner. */
  async decline(shareId: string): Promise<boolean> {
    await this.ready()
    if (
      !this.currentShares()?.has(shareId) ||
      this.store.get(shareId) ||
      this.store.hasUnread(shareId)
    ) {
      return false
    }
    this.store.decline(shareId, this.now())
    this.publish()
    await this.deps.cloud()?.decline(shareId)
    return true
  }

  /** Accepts; dials a fresh invite at once so it is spent before it expires, and an online host so
   *  its agent is listed live. */
  private async advance(entry: SharedBotHostEntry): Promise<void> {
    const share = this.currentShares()?.get(entry.shareId)
    if (!share) {
      return
    }
    this.linkFor(entry).noteHostOnline(share.hostOnline)
    const step = this.offerWaits.nextStep(entry, share, this.now())
    if (step.kind === 'accept') {
      const answer = await this.deps.cloud()?.accept(entry.shareId, {
        v: 1,
        devicePublicKey: entry.deviceKey.publicKeyB64,
        sealKey: entry.sealKey.publicKeyB64
      })
      const kept = this.store.get(entry.shareId)
      if (
        answer?.ok &&
        !this.stopped &&
        kept?.deviceKey.publicKeyB64 === entry.deviceKey.publicKeyB64
      ) {
        this.store.put({ ...kept, acceptedAt: this.now() })
        this.offerWaits.accepted(entry)
      }
    } else if (step.kind === 'connect' && (step.credential.kind === 'invite' || share.hostOnline)) {
      const link = await this.linkFor(entry).connect()
      this.deps.failures?.linked(entry.shareId, link, share.hostOnline)
      await this.phones.endRemoved(entry.shareId)
    }
  }

  /** The link once any dial this entry can make has settled. */
  private async reach(entry: SharedBotHostEntry) {
    const link = this.linkFor(entry)
    const share = this.currentShares()?.get(entry.shareId)
    const step = share ? this.offerWaits.nextStep(entry, share, this.now()) : null
    return step?.kind === 'connect' ? link.connect() : link.settled()
  }

  /** Once a cloud read under way or asked for has its list applied (not its pairings), capped. */
  async settled(): Promise<void> {
    await this.reads.nextListed()
  }

  private entryFor(environmentId: string): SharedBotHostEntry | undefined {
    return this.store.readableEntry(environmentId)
  }

  protected currentShares(): Map<string, MineShare> | null {
    if (!this.shares) {
      return null
    }
    return this.deps.onlyAccount && this.sharesAccount !== this.deps.account() ? null : this.shares
  }

  private readonly onAccountSwitched = (): void => {
    this.ownersLeft.clear()
    if (this.deps.onlyAccount) {
      this.shares = null
      this.sharesAccount = null
    }
    this.publish()
  }

  private linkFor(entry: SharedBotHostEntry): SharedBotHostLink {
    let link = this.links.get(entry.shareId)
    if (!link) {
      link = sharedBotHostLink({
        environmentId: entry.environmentId,
        hasCredential: () => hasRelayCredential(this.store.get(entry.shareId), this.now()),
        onHostFullChanged: () => {
          if (this.closingBatch === 0) {
            this.publish()
          }
        },
        // The host refused this device, or dropped it while live (a revoke closes it): the cloud says.
        onLinkChanged: (next, previous) => {
          if (this.closingBatch > 0) {
            return
          }
          if (previous === 'live') {
            this.ownersLeft.linkDropped(entry.environmentId)
          }
          this.publish()
          if (next === 'unpaired' || (previous === 'live' && next === 'offline')) {
            void this.refresh()
            clearTimeout(this.dropRead)
            this.dropRead = setTimeout(() => void this.refresh(), DROP_READ_AGAIN_MS)
            this.dropRead.unref?.()
          }
        }
      })
      this.links.set(entry.shareId, link)
    }
    return link
  }

  private publish(): void {
    this.deps.publish(this.state())
  }
}
