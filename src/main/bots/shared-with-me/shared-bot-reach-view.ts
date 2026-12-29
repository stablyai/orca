// How the window sees one shared agent: its share's card, and how its host is reached now.
import {
  sharedBotHostView,
  type SharedBotHostView
} from '#shared/bots/shared-with-me/shared-bot-hosts'
import type { SharedBotHostLink } from './shared-bot-host-link'
import { fingerprintOrchestrationPeer } from '../../runtime/orchestration/federation/environment-transport'
import { sharedBotHostKey, type SharedBotHostEntry } from './shared-bot-host-store'
import { sharedBotCard } from './shared-bot-mine-apply'
import type { SharedBotHeldSends } from './shared-bot-held-sends'
import type { SharedBotOfferWaits } from './shared-bot-offer-waits'
import type { MineShare } from './shared-bot-pairing'

export function sharedBotReachView(
  entry: SharedBotHostEntry,
  share: MineShare | undefined,
  link: Pick<SharedBotHostLink, 'current' | 'hostFull'>,
  from: {
    offerWaits: Pick<SharedBotOfferWaits, 'connecting'>
    held: Pick<SharedBotHeldSends, 'views'>
  }
): SharedBotHostView {
  const hostFull = link.hostFull()
  const hostKey = sharedBotHostKey(entry)
  return sharedBotHostView(sharedBotCard(entry, share), {
    link: link.current(),
    ...(hostKey ? { hostFingerprint: fingerprintOrchestrationPeer(hostKey) } : {}),
    accepting: from.offerWaits.connecting(entry.shareId, link.current()),
    ...(hostFull ? { hostFull } : {}),
    holds: entry.hostKey !== undefined,
    held: from.held.views(entry)
  })
}
