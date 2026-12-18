// The shapes the WeChat host service exposes: its dependency bag and the per-bot state the
// settings surface reads.
import type { WechatApiClient } from './wechat-api-client'
import type { WechatCredentialStore, WechatBotCredential } from './wechat-credential-store'
import type { WechatStateStore } from './wechat-state-store'
import type { Bot } from '../../shared/bot-types'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { WechatPollState } from '../../shared/connector-bot-wechat-contract'
import type { Automation } from '../../shared/automations/automation-definition'
import type { AutomationRunEvent } from '../../shared/automation-event-triggers'
import type { WechatAutomationGate } from './wechat-bridge'

export type WechatHostServiceDeps = {
  userDataPath: string
  getBots: () => readonly Bot[]
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  replyJournal?: () => ConnectorReplyJournal | null
  credentialStore?: WechatCredentialStore
  stateStore?: WechatStateStore
  isEnabled?: () => boolean
  fetchFn?: typeof fetch
  now?: () => number
  onStateChanged?: () => void
  /** The host's automations and its run path, so wechat.message rules run on this host. */
  automations?: () => readonly Pick<Automation, 'id' | 'enabled' | 'bot' | 'on'>[]
  runForEvent?: (
    automationId: string,
    event: AutomationRunEvent,
    gate?: WechatAutomationGate
  ) => Promise<unknown>
  /** Test hooks: retry pacing only; the base URL comes from each credential. */
  connectRetryBaseMs?: number
  outboxRetryBaseMs?: number
}

export type WechatBotRuntimeState = {
  wechatBotId: string
  botId: string
  ownerUserId: string
  ownerName?: string
  botName?: string
  pollState: WechatPollState
  lastError?: string
}

/** The client a connected bot's sends go through; the sender and bridge resolve it by id. */
export type WechatClientResolver = (wechatBotId: string) => WechatApiClient | null

export type { WechatBotCredential }
