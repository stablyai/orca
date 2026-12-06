// The agents shared with this Orca account: found on Orca Cloud, paired over Orca Relay, and reached by
// the window as hosts of their own. A message to a host that is away is held in Orca Cloud.
import type { SharedBotHostFailures } from './shared-bot-host-failures'
import {
  SHARED_HOSTS_HOLD_WHILE_AWAY,
  sharedBotHostView,
  type SharedBotHostsState
} from '../../../shared/bots/shared-bot-hosts'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RpcResponse } from '../../../shared/remote-runtime/rpc/rpc-response-shape'
import { SharedBotHostLinks } from './shared-bot-host-link'
import { SharedBotHostStore, type SharedBotHostEntry } from './shared-bot-host-store'
import {
  acceptSharedBot,
  activeSharedBots,
  advanceSharedBotEntry,
  applySharedBotMine,
  declineSharedBot,
  isSharedRequestSuppressedByPairing,
  listedSharedBots,
  reconcilePairedSharedBots,
  sharedBotCard,
  sharedBotRequests
} from './shared-bot-mine-apply'
import { SharedBotHeldSends } from './shared-bot-held-sends'
import { sharedBotUnshared } from './shared-bot-host-answers'
import { callHoldingHost } from './shared-bot-held-call'
import { nextPairingStep, type MineShare } from './shared-bot-pairing'
import { SerialRerun } from '../../../shared/concurrency/serial-rerun'
import { CloudSharesSupport, type SharedBotsCloud } from './shared-bots-cloud'
import { SharedBotOfferWaits } from './shared-bot-offer-waits'
import { SharedBotPhoneGrants } from './shared-bot-phone-grants'
import { SharedBotReadPace, type SharedBotReadPaceDeps } from './shared-bot-read-pace'
import { hasRelayCredential } from './shared-bot-host-key'

// How long a call on a dropped link waits for the share list to say whether it was a revoke.
const SHARES_LIST_WAIT_MS = 5000

export type SharedBotHostsDeps = Partial<Pick<SharedBotReadPaceDeps, 'invites' | 'random'>> & {
  userDataPath: string
  cloud: () => SharedBotsCloud | null
  /** The signed-in Orca account the cloud is read as; null signed out. */
  account: () => string | null
  /** Orca Cloud's connector origin, for this computer's phones; null without a cloud. */
  connectorOrigin?: () => string | null
  publish: (state: SharedBotHostsState) => void
  failures?: SharedBotHostFailures
  now?: () => number
  /** Canonical E2EE host public keys of servers paired on this computer; matching shares stay parked. */
  pairedHostKeys?: () => ReadonlySet<string>
  /** Resolves once `pairedHostKeys` reflects disk at startup, before shares are listed or dialed. */
  pairedHostKeysReady?: () => Promise<void>
  /** Retires a parked share's renderer status owner without closing its phone-provisioning Relay link. */
  retireStatusOwner?: (environmentId: string) => void
}

export class SharedBotHosts {
  readonly store: SharedBotHostStore
  private readonly links: SharedBotHostLinks
  // Null until the cloud first answers: every kept share is listed meanwhile, none dropped.
  private shares: Map<string, MineShare> | null = null
  private readonly held: SharedBotHeldSends
  private readonly reads = new SerialRerun((applied) => this.readMine(applied), SHARES_LIST_WAIT_MS)
  private readonly pace: SharedBotReadPace
  private readonly offerWaits = new SharedBotOfferWaits()
  private readonly now: () => number
  private loaded: Promise<void> | null = null
  private lastPairedHostKeys: ReadonlySet<string> = new Set()
  private stopped = false
  private readonly sharing = new CloudSharesSupport(() => this.deps.account())
  /** This computer's phones' keys to the shared agents. */
  readonly phones: SharedBotPhoneGrants

  constructor(private readonly deps: SharedBotHostsDeps) {
    this.store = new SharedBotHostStore(deps.userDataPath)
    this.now = deps.now ?? Date.now
    this.links = new SharedBotHostLinks({
      hasCredential: (shareId) => hasRelayCredential(this.store.get(shareId), this.now()),
      onChanged: (next, previous) => {
        this.publish()
        if (next === 'unpaired' || (previous === 'live' && next === 'offline')) {
          void this.refresh()
        }
      }
    })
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
      listed: () => this.active(),
      reach: (entry) => this.reach(entry),
      request: (entry, method, params) => this.links.forEntry(entry).request(method, params),
      account: () => deps.account(),
      origin: () => deps.connectorOrigin?.() ?? null,
      requests: () => sharedBotRequests(this.store, this.shares),
      answer: (shareId, accept) =>
        accept ? this.accept(shareId, { allowPaired: true }) : this.decline(shareId)
    })
    this.pace = new SharedBotReadPace({
      ...deps,
      now: this.now,
      read: () => void this.refresh(),
      nextReadMs: (woken) => this.offerWaits.nextReadMs(this.active(), this.readState, woken)
    })
  }

  // What sets the read pace for one entry: pairing, away or holding a message reads sooner.
  private readonly readState = (entry: SharedBotHostEntry) => ({
    link: this.links.forEntry(entry).current(),
    waiting: entry.held.some((held) => this.held.isWaiting(held))
  })

  /** The kept shares (and paired-server keys, if supplied) are loaded, so `views` lists them. */
  ready(): Promise<void> {
    return (this.loaded ??= Promise.all([
      this.store.load(),
      this.deps.pairedHostKeysReady?.().catch(() => undefined)
    ]).then(() => {
      this.lastPairedHostKeys = new Set(this.deps.pairedHostKeys?.())
    }))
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
    this.links.closeAll(this.store.list().map((entry) => entry.environmentId))
  }

  /** Every change to the kept shares so far is on disk. */
  flushed(): Promise<void> {
    return this.store.flushed()
  }

  state(): SharedBotHostsState {
    return { hosts: this.views(), sharing: this.sharing.value, requests: this.requests() }
  }

  views(): SharedBotHostsState['hosts'] {
    return this.listed().map((entry) => {
      const link = this.links.forEntry(entry).current()
      return sharedBotHostView(sharedBotCard(entry, this.shares?.get(entry.shareId)), {
        link,
        accepting: this.offerWaits.connecting(entry.shareId, link),
        holds: entry.hostKey !== undefined,
        held: this.held.views(entry)
      })
    })
  }

  /** The kept shares the cloud still lists, including those hidden on this Mac behind a paired server. */
  active(): SharedBotHostEntry[] {
    return activeSharedBots(this.store, this.shares)
  }

  /** The kept shares visible on this Mac, excluding those dropped by the cloud or hidden behind a paired server. */
  listed(): SharedBotHostEntry[] {
    return listedSharedBots(this.store, this.shares, this.deps.pairedHostKeys?.())
  }

  /** Parks shares whose host is now paired here, un-parks ones whose pairing left, and publishes. */
  async reconcilePairedHostKeys(previousPairedHostKeys?: ReadonlySet<string>): Promise<void> {
    await this.ready()
    const previous = previousPairedHostKeys ?? this.lastPairedHostKeys
    this.lastPairedHostKeys = new Set(this.deps.pairedHostKeys?.())
    if (!this.stopped) {
      reconcilePairedSharedBots(this.hostDeps(), previous)
    }
  }

  /** Reads the account's shares, follows each one's pairing, and schedules the next read. One read
   *  at a time: one asked for meanwhile runs once after it, so no older answer lands last. */
  refresh(): Promise<void> {
    // A sign-out or switch hides sharing now, not after a read still out for the last account.
    this.sharing.forgetIfSwitched(() => this.publish())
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
    const answer = this.stopped
      ? null
      : await this.sharing.read(this.deps.cloud(), () => this.publish(), wait)
    if (this.stopped) {
      applied()
      return
    }
    // Signed out: the account's shares, keys and links go with it. Any other failure keeps them.
    const shares = this.sharing.sharesIn(answer)
    if (shares) {
      this.applyMine(shares, read)
    }
    applied()
    if (shares) {
      await Promise.all(
        this.store.list().map((entry) => advanceSharedBotEntry(this.hostDeps(), entry))
      )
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
    const ended = await this.endedAnswer(environmentId, method)
    if (ended || !this.entryFor(environmentId)) {
      return ended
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
    return !this.entryFor(environmentId) && this.store.wasRemoved(environmentId)
      ? sharedBotUnshared(method)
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
      return sharedBotUnshared(method)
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
  private applyMine(shares: readonly MineShare[], read: number): void {
    this.shares = new Map(shares.map((share) => [share.shareId, share]))
    applySharedBotMine(
      {
        store: this.store,
        held: this.held,
        closeLink: (shareId) => this.links.close(shareId, this.store.get(shareId)?.environmentId)
      },
      shares,
      read
    )
  }

  /** Accept: keeps the share and runs its accept and pairing; false when it isn't offered now. */
  async accept(shareId: string, options?: { allowPaired?: boolean }): Promise<boolean> {
    await this.ready()
    return acceptSharedBot(this.hostDeps(), shareId, options)
  }

  /** Decline: kept, so it is never offered again, and told to the cloud for the owner. */
  async decline(shareId: string): Promise<boolean> {
    await this.ready()
    return declineSharedBot(this.hostDeps(), shareId)
  }

  private hostDeps() {
    return {
      store: this.store,
      shares: this.shares,
      pairedHostKeys: () => this.deps.pairedHostKeys?.(),
      now: this.now,
      cloud: this.deps.cloud,
      offerWaits: this.offerWaits,
      failures: this.deps.failures,
      links: this.links,
      stopped: () => this.stopped,
      retireStatusOwner: this.deps.retireStatusOwner,
      advance: (entry: SharedBotHostEntry) => advanceSharedBotEntry(this.hostDeps(), entry),
      publish: () => this.publish(),
      refresh: () => this.refresh(),
      schedulePace: () => this.pace.schedule(),
      endRemovedPhones: (shareId: string) => this.phones.endRemoved(shareId)
    }
  }

  private linkFor(entry: SharedBotHostEntry) {
    return this.links.forEntry(entry)
  }

  /** The link once any dial this entry can make has settled. */
  private reach(entry: SharedBotHostEntry) {
    const link = this.linkFor(entry)
    const share = this.shares?.get(entry.shareId)
    return share && nextPairingStep(entry, share, this.now()).kind === 'connect'
      ? link.connect()
      : link.settled()
  }

  /** Once a cloud read under way or asked for has its list applied (not its pairings), capped. */
  async settled(): Promise<void> {
    await this.reads.nextListed()
  }

  private entryFor(environmentId: string): SharedBotHostEntry | undefined {
    return this.listed().find((entry) => entry.environmentId === environmentId)
  }

  private requests() {
    const paired = this.deps.pairedHostKeys?.()
    return sharedBotRequests(this.store, this.shares, (share) =>
      isSharedRequestSuppressedByPairing(paired, this.store, share)
    )
  }

  private publish(): void {
    this.deps.publish(this.state())
  }
}
