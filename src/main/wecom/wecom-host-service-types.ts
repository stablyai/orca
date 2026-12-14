// What the WeCom host needs from the app: its bots, its own data folder, and a way to say "changed".
import type { Bot } from '../../shared/bot-types'
import type { ConnectorWeComBotStatus } from '../../shared/connector-bot-wecom-contract'
import type { WeComCredentialStore } from './wecom-credential-store'

/**
 * One host per BotID, and one BotID per host: the platform keeps a single long connection per AI
 * bot, so a second host that subscribes takes the connection away from the first. The desktop,
 * `orca serve` and orcad each have their own data folder, so a BotID may be saved on only one of
 * them at a time; the other shows `taken_over` and stops competing instead of flapping.
 */
export type WeComHostServiceDeps = {
  userDataPath: string
  getBots: () => readonly Bot[]
  isEnabled?: () => boolean
  credentialStore?: WeComCredentialStore
  onStateChanged?: () => void
  /** A private deployment's long-connection address (tests use a local one). */
  wsUrl?: string
  /** Tests shrink the SDK's backoff; production leaves the SDK's own 1s..30s. */
  reconnectBaseMs?: number
  heartbeatIntervalMs?: number
  now?: () => number
}

export type WeComHostStatus = ConnectorWeComBotStatus

export type WeComBotSignal = {
  wecomBotId: string
  botId: string
  state: ConnectorWeComBotStatus['connectionState']
  failureReason?: ConnectorWeComBotStatus['failureReason']
}
