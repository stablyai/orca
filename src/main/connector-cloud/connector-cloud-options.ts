import type { ConnectorMachine } from './connector-machine'
import type { ConnectorTokenMint } from './connector-transport'
import type { ConnectorReplyJournal } from './connector-reply-outbox'
import type { ConnectorWakeSocketFactory } from './polling/connector-wake-socket'
import type { InviteWakeSignIn } from './connector-invite-wake'

/** What a host's link to the Orca Cloud connector is built from. */
export type ConnectorCloudOptions = {
  userDataPath: string
  origin: string
  machine: ConnectorMachine
  /** The signed-in Orca account, or null while signed out. */
  account: () => string | null
  /** Quitting or relaunching into another profile: nothing new starts, as for the relay. */
  isFenced: () => boolean
  /** Mints connector tokens for one account and no other. */
  mintFor: (account: string) => ConnectorTokenMint
  /** `status()` may have changed. */
  onStatusChanged?: () => void
  /** The signed-in account is another one, or none: setups in flight belong to the old one. */
  onAccountSwitched?: () => void
  /** A sign-in, also as the same account, or another active team. */
  onAccountChanged?: () => void
  fetchImpl?: typeof globalThis.fetch
  /** The journal's reply outbox; null while no journal is open. */
  replyJournal?: () => ConnectorReplyJournal | null
  /** A Slack reply or turn-end settled (accepted after journal.sent, or dropped). */
  onRepliesSettled?: (externalId?: string) => void
  /** The cloud asked this host to re-send open Slack item-ask cards. */
  onRefillItemAsks?: () => void
  /** The sign-in's own way to the share list and the invite wake; without it shares are read as a
   *  connector. */
  signIn?: InviteWakeSignIn
  /** Opens wake sockets; tests pass a fake. */
  wakeSocketFactory?: ConnectorWakeSocketFactory
  /** Whether an agent's link to an item names one on this computer, read for the profile in use;
   *  null when its numbers can't be read (connector-item-links.ts). */
  botItemNumbers?: () => Promise<((number: number) => boolean) | null>
}
