import { createHash } from 'node:crypto'
import type { Bot } from '#shared/bot-types'
import type { RelayFailureReason, RelaySlot, RelaySlotSetup } from '#shared/bots/bot-model-relay'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { RelayFailureClassification } from '#shared/bots/bot-model-relay-failure'
import type { BotModelRelayRuntimeState } from '#shared/bots/bot-model-relay-state'
import { tuiAgentDisplayName } from '#shared/agent-launch/catalog/tui-agent-display-names'
import type { SyncBotRelayOptions } from './chats/bot-launch-sync'
import type { BotModelRelayStore } from './bot-model-relay-store'

export type RelayClaimTerminalEvent = {
  sessionId: string
  failedTurnId: string
  aliases: readonly string[]
  outcome: 'aborted' | 'halted'
}

export type RelayContinuationResult =
  | { kind: 'ok'; send: RelayContinuationSend }
  | { kind: 'superseded'; detail: string }
  | { kind: 'refused'; detail: string }

export type RelayControllerCollabHost = {
  readonly deps: BotModelRelayControllerDeps
  readonly store: BotModelRelayStore
  readonly claims: Map<string, RelayClaim>
  readonly nextSends: Map<string, RelayContinuationSend>
  readonly processed: Set<string>
  readonly workingChats: Map<string, Set<string>>
  readonly isDisposed: () => boolean
  readonly now: () => number
  readonly hostNow: () => StructuredAgentSessionHost | null
  readonly botById: (botId: string) => Bot | undefined
  readonly botOfSession: (sessionId: string, host: StructuredAgentSessionHost | null) => Bot | null
  readonly normalizedState: (
    bot: Bot,
    state: BotModelRelayRuntimeState
  ) => BotModelRelayRuntimeState
  readonly effectiveSetup: (bot: Bot) => { setup: RelaySlotSetup; activeSlot: RelaySlot }
  readonly relayConfigured: (bot: Bot) => boolean
  readonly userRevision: (botId: string) => number
  readonly workEpoch: (botId: string) => number
  readonly bumpWorkEpoch: (botId: string) => void
  readonly markDeclined: (sessionId: string, turnId: string) => void
  readonly warn: (message: string, error?: unknown) => void
  readonly emitChanged: (botId?: string) => void
  readonly serialize: <T>(botId: string, operation: () => Promise<T>) => Promise<T>
  readonly turnItemId: (
    host: StructuredAgentSessionHost,
    sessionId: string,
    turnId: string
  ) => Promise<string | undefined>
  readonly aliasClaim: (sessionId: string, claim: RelayClaim, itemId: string) => void
  readonly abortClaim: (key: string) => void
  readonly markHaltedClaim: (key: string) => void
  readonly notifyClaimTerminal: (claim: RelayClaim, outcome: 'aborted' | 'halted') => void
  readonly notifyClaimSettled: () => void
  readonly resolveContinuedClaims: (sessionId: string, completedTurnId: string) => void
  readonly pickTarget: (
    bot: Bot,
    state: BotModelRelayRuntimeState,
    fromSlot: RelaySlot,
    now: number
  ) => RelaySlotSetup | null
  readonly heldForNetwork: (
    bot: Bot,
    claim: RelayClaim,
    classification: RelayFailureClassification
  ) => Promise<boolean>
  readonly relayLocked: (
    botId: string,
    sessionId: string,
    failedTurnId: string,
    classification: RelayFailureClassification,
    at: number
  ) => Promise<(() => Promise<void>) | void>
  readonly allFailedLocked: (
    botId: string,
    sessionId: string,
    failedTurnId: string,
    fromSlot: RelaySlot,
    classification: RelayFailureClassification,
    at: number
  ) => Promise<void>
  readonly evaluateSwitchbackLocked: (
    botId: string,
    now: number
  ) => Promise<(() => Promise<void>) | void>
  readonly syncActiveSlotChange: (
    botId: string,
    from: RelaySlot,
    to: RelaySlot,
    options?: SyncBotRelayOptions
  ) => Promise<void>
  readonly sendContinuation: (args: {
    bot: Bot
    sessionId: string
    failedTurnId: string
    failedItemId?: string
    target: RelaySlotSetup
    at: number
  }) => Promise<RelayContinuationResult>
  readonly appendAuditRow: (
    host: StructuredAgentSessionHost,
    sessionId: string,
    clientMessageId: string,
    text: string,
    tone?: 'warning'
  ) => Promise<void>
}

export const RELAY_CALLER = { callerKey: 'trusted-local:model-relay' } as const

export type RelayContinuationSend = {
  sessionId: string
  botId: string
  clientMessageId: string
  fingerprint: string
  targetSlot: RelaySlot
  failedTurnId: string
}

export type RelayClaim = {
  botId: string
  sessionId: string
  failedTurnId: string
  fromSlot: RelaySlot
  reason: RelayFailureReason
  baseRevision: number
  baseUserRevision: number
  at: number
  /** `waiting`: held until the network is back, then retried on the same model. */
  state: 'pending' | 'waiting' | 'continued' | 'resolved' | 'halted' | 'aborted'
  /** Request turn id and its journal turn item id, so watchers can look the claim up by either. */
  aliases: string[]
  nextSend?: RelayContinuationSend
  /** The turn that took over was seen running, so its chat coming to rest ends it. */
  ran?: boolean
}

/** The relay is still deciding on, holding or continuing this failed turn. */
export function relayClaimOpen({ state }: RelayClaim): boolean {
  return state === 'pending' || state === 'waiting' || state === 'continued'
}

export type BotModelRelayControllerDeps = {
  bots: () => readonly Bot[]
  store: BotModelRelayStore
  host?: () => StructuredAgentSessionHost | null
  watchHost?: (listener: () => void) => () => void
  notifyOwner?: (
    bot: Bot,
    failures: readonly { slot: RelaySlot; reason: RelayFailureReason; detail?: string }[]
  ) => void
  onStateChanged?: (botId?: string) => void
  /** Called after the active slot changed so existing chats can follow same-agent options. */
  onActiveSlotChanged?: (
    botId: string,
    from: RelaySlot,
    to: RelaySlot,
    bot: Bot,
    options?: SyncBotRelayOptions
  ) => void | Promise<void>
  /** Whether any AI service answers; without it an outage relays like any other failure. */
  networkReachable?: () => Promise<boolean>
  networkPollMs?: number
  now?: () => number
  tickMs?: number
  log?: (message: string, error?: unknown) => void
}

export function modelLabel(setup: Pick<RelaySlotSetup, 'agent' | 'launch'>): string {
  const agent = tuiAgentDisplayName(setup.agent) ?? setup.agent
  const model = setup.launch?.model
  return model ? `${agent} · ${model}` : agent
}

export function relayContinuationOperationId(
  botId: string,
  sessionId: string,
  failedTurnId: string,
  targetSlot: RelaySlot,
  at: number
): string {
  const hash = createHash('sha256')
    .update(JSON.stringify(['model-relay', botId, sessionId, failedTurnId, targetSlot]))
    .digest('hex')
    .slice(0, 32)
  return `${String(Math.trunc(at)).padStart(13, '0')}-${hash}`
}

export function relayAuditId(
  kind: string,
  sessionId: string,
  turnId: string,
  slot: RelaySlot | 'all'
): string {
  const hash = createHash('sha256')
    .update(JSON.stringify(['model-relay-audit', kind, sessionId, turnId, slot]))
    .digest('hex')
    .slice(0, 20)
  return `model-relay:${kind}:${hash}`
}

export function refusalDetail(refusal: unknown): string {
  if (refusal && typeof refusal === 'object') {
    if ('message' in refusal && typeof refusal.message === 'string' && refusal.message.trim()) {
      return refusal.message.trim().slice(0, 200)
    }
    if ('code' in refusal && typeof refusal.code === 'string') {
      return refusal.code.slice(0, 200)
    }
  }
  return 'relay send refused'
}
