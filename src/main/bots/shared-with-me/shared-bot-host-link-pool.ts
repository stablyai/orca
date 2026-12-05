// Active links to shared agent hosts: creation, pairing advancement, and closing links and
// underlying connections on revoke, account switch, or shutdown.
import { pairedTeammateViewHost } from '../../../shared/remote-runtime/pairing/paired-teammate-views'
import { parsePersonWorkspaceKey } from '../../../shared/workspace/identity/person-workspace-key'
import { teammateViewKeyOf } from '../../../shared/workspace/identity/teammate-view-owner-name'
import { listRuntimeEnvironmentTransportIds } from '../../ipc/runtime-environments/connections/runtime-environment-transport-retirement'
import type { SharedBotHostFailures } from './shared-bot-host-failures'
import { hasRelayCredential } from './shared-bot-host-key'
import {
  endSharedBotHostConnections,
  sharedBotHostLink,
  type SharedBotHostLink
} from './shared-bot-host-link'
import type { SharedBotHostEntry, SharedBotHostStore } from './shared-bot-host-store'
import type { SharedBotOfferWaits } from './shared-bot-offer-waits'
import { nextPairingStep, type MineShare, type SharedBotLink } from './shared-bot-pairing'
import type { SharedBotsCloud } from './shared-bots-cloud'

export type SharedBotHostLinkPoolDeps = {
  store: SharedBotHostStore
  cloud: () => SharedBotsCloud | null
  account: () => string | null
  isStopped: () => boolean
  now: () => number
  offerWaits: SharedBotOfferWaits
  failures?: SharedBotHostFailures
  onChanged: () => void
  onNeedsRefresh: () => void
  endRemovedPhones: (shareId: string) => Promise<void>
}

function closeSharedBotTeammateViewConnections(botIds: ReadonlySet<string>): void {
  if (botIds.size === 0) {
    return
  }
  for (const transportId of listRuntimeEnvironmentTransportIds()) {
    if (pairedTeammateViewHost(transportId) !== null) {
      continue
    }
    const key = teammateViewKeyOf(transportId)
    const ref = key ? parsePersonWorkspaceKey(key) : null
    if (ref && botIds.has(ref.botId)) {
      endSharedBotHostConnections(transportId)
    }
  }
}

export class SharedBotHostLinkPool {
  private readonly links = new Map<string, SharedBotHostLink>()

  constructor(private readonly deps: SharedBotHostLinkPoolDeps) {}

  forEntry(entry: SharedBotHostEntry): SharedBotHostLink {
    let link = this.links.get(entry.shareId)
    if (!link) {
      link = sharedBotHostLink({
        environmentId: entry.environmentId,
        hasCredential: () =>
          hasRelayCredential(this.deps.store.get(entry.shareId), this.deps.now()),
        // The host refused this device, or dropped it while live (a revoke closes it): the cloud says.
        onLinkChanged: (next, previous) => {
          if (this.links.get(entry.shareId) !== link) {
            return
          }
          this.deps.onChanged()
          if (next === 'unpaired' || (previous === 'live' && next === 'offline')) {
            this.deps.onNeedsRefresh()
          }
        }
      })
      this.links.set(entry.shareId, link)
    }
    return link
  }

  /** Closes one share's link and any host or teammate-view connection open for it. */
  closeOne(
    shareId: string,
    entry: Pick<SharedBotHostEntry, 'environmentId' | 'botId'> | undefined
  ): void {
    const link = this.links.get(shareId)
    this.links.delete(shareId)
    link?.close()
    if (entry) {
      endSharedBotHostConnections(entry.environmentId)
      closeSharedBotTeammateViewConnections(new Set([entry.botId]))
    }
  }

  /** Closes every open link, host connection, and shared-host teammate view without touching saved state. */
  closeAll(entries: readonly Pick<SharedBotHostEntry, 'environmentId' | 'botId'>[]): void {
    const links = [...this.links.values()]
    this.links.clear()
    for (const link of links) {
      link.close()
    }
    const botIds = new Set<string>()
    // As an ended share's: its host's connections go even where no link was made here.
    for (const entry of entries) {
      endSharedBotHostConnections(entry.environmentId)
      botIds.add(entry.botId)
    }
    closeSharedBotTeammateViewConnections(botIds)
  }

  /** The link once any dial this entry can make has settled. */
  async reach(entry: SharedBotHostEntry, share: MineShare | undefined): Promise<SharedBotLink> {
    const link = this.forEntry(entry)
    const step = share ? nextPairingStep(entry, share, this.deps.now()) : null
    return step?.kind === 'connect' ? link.connect() : link.settled()
  }

  /** Advances pairing/connections for every listed entry of the current account. */
  async advanceAll(
    entries: readonly SharedBotHostEntry[],
    shares: ReadonlyMap<string, MineShare> | null
  ): Promise<void> {
    await Promise.all(entries.map((entry) => this.advance(entry, shares?.get(entry.shareId))))
  }

  /** Accepts; dials a fresh invite at once so it is spent before it expires, and an online host so
   *  its agent is listed live. */
  async advance(entry: SharedBotHostEntry, share: MineShare | undefined): Promise<void> {
    const account = this.deps.account()
    if (!share || !account) {
      return
    }
    const step = nextPairingStep(entry, share, this.deps.now())
    if (step.kind === 'accept') {
      const answer = await this.deps.cloud()?.accept(entry.shareId, {
        v: 1,
        devicePublicKey: entry.deviceKey.publicKeyB64,
        sealKey: entry.sealKey.publicKeyB64
      })
      if (this.deps.isStopped() || this.deps.account() !== account) {
        return
      }
      if (answer?.ok) {
        this.deps.store.put({
          ...(this.deps.store.get(entry.shareId) ?? entry),
          acceptedAt: this.deps.now()
        })
        this.deps.offerWaits.accepted(entry)
      }
    } else if (step.kind === 'connect' && (step.credential.kind === 'invite' || share.hostOnline)) {
      const link = await this.forEntry(entry).connect()
      if (this.deps.isStopped() || this.deps.account() !== account) {
        return
      }
      this.deps.failures?.linked(entry.shareId, link, share.hostOnline)
      await this.deps.endRemovedPhones(entry.shareId)
    }
  }
}
