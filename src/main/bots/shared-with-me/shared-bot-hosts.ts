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
import { SharedBotHostLinkPool } from './shared-bot-host-link-pool'
import { SharedBotHostStore, type SharedBotHostEntry } from './shared-bot-host-store'
import {
  acceptSharedBotInStore,
  applySharedBotMine,
  declineSharedBotInStore,
  sharedBotCard,
  sharedBotRequests
} from './shared-bot-mine-apply'
import { SharedBotHeldSends } from './shared-bot-held-sends'
import { sharedBotUnshared } from './shared-bot-host-answers'
import { reachAndCallHoldingHost } from './shared-bot-held-call'
import type { MineShare } from './shared-bot-pairing'
import { SerialRerun } from '../../../shared/concurrency/serial-rerun'
import { CloudSharesSupport, type SharedBotsCloud } from './shared-bots-cloud'
import { SharedBotOfferWaits } from './shared-bot-offer-waits'
import { SharedBotPhoneGrants } from './shared-bot-phone-grants'
import { SharedBotReadPace, type SharedBotReadPaceDeps } from './shared-bot-read-pace'

// How long a call on a dropped link waits for the share list to say whether it was a revoke.
const SHARES_LIST_WAIT_MS = 5000

export type SharedBotHostsDeps = Partial<Pick<SharedBotReadPaceDeps, 'invites' | 'random'>> & {
  userDataPath: string
  cloud: () => SharedBotsCloud | null
  /** The signed-in Orca account the cloud is read as; null signed out. */
  account: () => string | null
  /** Whether legacy rows with no account may be claimed now (e.g. while team sharing is on). */
  canClaim?: () => boolean
  /** Orca Cloud's connector origin, for this computer's phones; null without a cloud. */
  connectorOrigin?: () => string | null
  publish: (state: SharedBotHostsState) => void
  failures?: SharedBotHostFailures
  now?: () => number
}

export class SharedBotHosts {
  readonly store: SharedBotHostStore
  private readonly links: SharedBotHostLinkPool
  // Null until the cloud first answers: every kept share is listed meanwhile, none dropped.
  private shares: Map<string, MineShare> | null = null
  private readonly held: SharedBotHeldSends
  private readonly reads = new SerialRerun((applied) => this.readMine(applied), SHARES_LIST_WAIT_MS)
  private readonly pace: SharedBotReadPace
  private readonly offerWaits = new SharedBotOfferWaits()
  private readonly now: () => number
  private loaded: Promise<void> | null = null
  private stopped = false
  private activeAccount: string | null
  private readonly signingOutAccounts = new Set<string>()
  private readonly sharing = new CloudSharesSupport(() => this.deps.account())
  /** This computer's phones' keys to the shared agents. */
  readonly phones: SharedBotPhoneGrants

  constructor(private readonly deps: SharedBotHostsDeps) {
    this.activeAccount = deps.account()
    this.store = new SharedBotHostStore(deps.userDataPath, {
      account: () => deps.account(),
      canClaim: deps.canClaim
    })
    this.now = deps.now ?? Date.now
    this.links = new SharedBotHostLinkPool({
      store: this.store,
      cloud: deps.cloud,
      account: () => deps.account(),
      isStopped: () => this.stopped,
      now: this.now,
      offerWaits: this.offerWaits,
      failures: deps.failures,
      onChanged: () => this.publish(),
      onNeedsRefresh: () => void this.refresh(),
      endRemovedPhones: (shareId) => this.phones.endRemoved(shareId)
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
      listed: () => this.listed(),
      reach: this.reach,
      request: (entry, method, params) => this.linkFor(entry).request(method, params),
      account: () => deps.account(),
      origin: () => deps.connectorOrigin?.() ?? null,
      requests: () => sharedBotRequests(this.store, this.currentShares()),
      answer: (shareId, accept) => (accept ? this.accept(shareId) : this.decline(shareId))
    })
    this.pace = new SharedBotReadPace({
      ...deps,
      now: this.now,
      read: () => void this.refresh(),
      nextReadMs: (woken) => this.offerWaits.nextReadMs(this.store.list(), this.readState, woken)
    })
  }

  // What sets the read pace for one entry: pairing, away or holding a message reads sooner.
  private readonly readState = (entry: SharedBotHostEntry) => ({
    link: this.linkFor(entry).current(),
    waiting: entry.held.some((held) => this.held.isWaiting(held))
  })
  private readonly reach = (entry: SharedBotHostEntry) =>
    this.links.reach(entry, this.currentShares()?.get(entry.shareId))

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
    this.links.closeAll(this.store.allEnvironmentIds())
  }

  /** Syncs per-account live state when the signed-in account changes; returns true on a switch. */
  private syncAccount(): boolean {
    const next = this.deps.account()
    const switched = next !== this.activeAccount
    if (switched) {
      const previous = this.activeAccount
      this.activeAccount = next
      if (next === null && previous !== null) {
        this.signingOutAccounts.add(previous)
      } else if (next !== null) {
        this.signingOutAccounts.delete(next)
      }
      this.links.closeAll(previous ? this.store.list(previous).map((e) => e.environmentId) : [])
      this.shares = null
      this.offerWaits.clear()
      this.held.reset()
    }
    if (next !== null) {
      this.store.claimUnassigned()
    }
    return switched
  }

  private currentShares(): ReadonlyMap<string, MineShare> | null {
    return this.deps.account() === this.activeAccount ? this.shares : null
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
    return this.listed().map((entry) => {
      const link = this.linkFor(entry).current()
      return sharedBotHostView(sharedBotCard(entry, shares?.get(entry.shareId)), {
        link,
        accepting: this.offerWaits.connecting(entry.shareId, link),
        holds: entry.hostKey !== undefined,
        held: this.held.views(entry)
      })
    })
  }

  /** The kept shares, but for those the cloud's last answer no longer lists. */
  listed(): SharedBotHostEntry[] {
    return this.store.list().filter((entry) => this.currentShares()?.has(entry.shareId) ?? true)
  }

  /** Reads the account's shares, follows each one's pairing, and schedules the next read. One read
   *  at a time: one asked for meanwhile runs once after it, so no older answer lands last. */
  refresh(): Promise<void> {
    let shouldPublish = this.syncAccount()
    // A sign-out or switch hides sharing now, not after a read still out for the last account.
    this.sharing.forgetIfSwitched(() => (shouldPublish = true))
    if (shouldPublish) {
      this.publish()
    }
    return this.reads.start()
  }

  private drainPendingSignOuts(read: number): void {
    for (const signingOut of this.signingOutAccounts) {
      this.signingOutAccounts.delete(signingOut)
      this.store.claimUnassigned(signingOut)
      this.applyMine([], read, signingOut)
    }
  }

  private async readMine(applied: () => void): Promise<void> {
    await this.ready()
    this.syncAccount()
    this.pace.began()
    const read = this.held.beginRead()
    const wait = this.offerWaits.take()
    const account = this.deps.account()
    // If an earlier sign-out was followed right away by another sign-in, finish clearing it first.
    if (!this.stopped && account !== null) {
      this.drainPendingSignOuts(read)
    }
    const answer = this.stopped
      ? null
      : await this.sharing.read(this.deps.cloud(), () => this.publish(), wait)
    if (this.stopped) {
      applied()
      return
    }
    // Signed out: the account's shares, keys and links go with it. Any other failure keeps them.
    const shares = this.sharing.sharesIn(answer)
    if (shares && account !== null) {
      this.applyMine(shares, read, account)
    } else if (shares) {
      this.drainPendingSignOuts(read)
    }
    applied()
    if (shares && account !== null && this.deps.account() === account) {
      await this.links.advanceAll(this.store.list(), this.currentShares())
    }
    this.offerWaits.settled(this.deps.account() === account ? wait : undefined)
    this.publish()
    this.pace.settled(answer?.ok === true)
  }

  /** A call its share answers here, before the paired path sends it: a share the owner ended, or, while
   *  held sends are on, a message held for a host that is away. Null sends it as any paired call. */
  async answerHere(
    environmentId: string,
    method: string,
    params: unknown,
    send: (method: string, params: unknown) => Promise<RpcResponse>
  ): Promise<RuntimeRpcResponse<unknown> | null> {
    const ended = await this.endedAnswer(environmentId, method)
    if (ended || !this.entryFor(environmentId) || !SHARED_HOSTS_HOLD_WHILE_AWAY) {
      return ended
    }
    return reachAndCallHoldingHost(
      {
        held: this.held,
        entryFor: (id) => this.entryFor(id),
        reach: this.reach,
        settled: () => this.settled()
      },
      environmentId,
      method,
      params,
      send
    )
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

  /** Sends a held message the host refused again; false when it isn't one, or wasn't held. */
  async sendAgain(environmentId: string, clientMessageId: string): Promise<boolean> {
    await this.ready()
    this.syncAccount()
    const entry = this.entryFor(environmentId)
    return entry ? this.held.sendAgain(entry, clientMessageId) : false
  }

  /** Applies the cloud's list: the kept shares it no longer lists are removed. */
  private applyMine(shares: readonly MineShare[], read: number, accountId: string): void {
    const live = this.deps.account()
    if (live === accountId || live === null) {
      this.shares = live ? new Map(shares.map((share) => [share.shareId, share])) : null
    }
    const closeLink = (shareId: string) =>
      this.links.closeOne(shareId, this.store.get(shareId, accountId)?.environmentId)
    applySharedBotMine({ store: this.store, held: this.held, closeLink, accountId }, shares, read)
  }

  /** Accept: keeps the share and runs its accept and pairing; false when it isn't offered now. */
  async accept(shareId: string): Promise<boolean> {
    await this.ready()
    this.syncAccount()
    const ok = Boolean(
      this.deps.account() &&
      acceptSharedBotInStore(this.store, this.currentShares(), shareId, this.now())
    )
    if (ok) {
      await this.refresh()
    }
    return ok
  }

  /** Decline: kept, so it is never offered again, and told to the cloud for the owner. */
  async decline(shareId: string): Promise<boolean> {
    await this.ready()
    this.syncAccount()
    const ok = Boolean(
      this.deps.account() &&
      declineSharedBotInStore(this.store, this.currentShares(), shareId, this.now())
    )
    if (ok) {
      this.publish()
      await this.deps.cloud()?.decline(shareId)
    }
    return ok
  }

  /** Once a cloud read under way or asked for has its list applied (not its pairings), capped. */
  async settled(): Promise<void> {
    await this.reads.nextListed()
  }

  private entryFor(environmentId: string): SharedBotHostEntry | undefined {
    return this.store.list().find((entry) => entry.environmentId === environmentId)
  }

  private linkFor(entry: SharedBotHostEntry) {
    return this.links.forEntry(entry)
  }

  private publish(): void {
    this.deps.publish(this.state())
  }
}
