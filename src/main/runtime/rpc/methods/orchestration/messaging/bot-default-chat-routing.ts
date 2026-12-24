// Runtime enforcement and concurrency-safe side-chat binding for per-bot `defaultChatRouting`.
import {
  isOrcaSessionId,
  parseOrcaSessionAddress
} from '../../../../../../shared/agent-session/identity/orca-session-address'
import type { Bot } from '../../../../../../shared/bot-types'
import { botDefaultChatRouting } from '../../../../../../shared/bot-types'
import { runKeyedSerializedOperation } from '../../../../../../shared/concurrency/keyed-serialized-operations'
import { failureHeldChat, type HeldChat } from '../../../../../bots/bot-held-chat-request'
import type { BotRequestPurpose } from '../../../../../bots/bot-request-policy'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { canonicalOrcaSessionId } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  readAgentSessionRecordStore,
  type AgentSessionRecordReader
} from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { botChatMailReach, type BotChatMailReach } from '../../bots-chats'
import type { ActingMail, ActingSender, ReceivingBot } from './bot-recipient'
import { BOT_REQUEST_NEW_CHAT_LANDING, botRequestPerSourceLanding } from './bot-request-chain'
import { sessionAddress } from './bot-request-conversation'

const OWNER_SCOPE = 'owner'

export type SourceSessionBindingIdentity = {
  scopeKey: string
  sourceKey: string
}

type BoundChatReachDecision =
  | { kind: 'reuse'; sessionId: string }
  | { kind: 'recreate' }
  | { kind: 'unavailable'; reason: string }

const sourceBindingQueues = new Map<string, Promise<void>>()

export async function resolveDefaultChatRoutingPlan(
  source: {
    runtime: OrcaRuntimeService
    receiving: ReceivingBot
    acting: ActingSender
    callerSessionId?: string
    senderPaneKey: string | undefined
    pairedSender?: ActingMail['pairedSender']
    teammate?: ActingMail['teammate']
  },
  target: Bot,
  purpose: BotRequestPurpose,
  inGroupScope: boolean,
  landsIn: string | null
): Promise<{
  openNewChat: boolean
  perSourceIdentity: SourceSessionBindingIdentity | null
  sendLandsIn: string | null
}> {
  const { receiving, acting } = source
  const usesDefaultRouting =
    !inGroupScope &&
    !receiving.newChat &&
    receiving.via === 'alias' &&
    !receiving.explicitHome &&
    !receiving.homeFallback &&
    purpose !== 'status' &&
    acting.bot?.id !== target.id
  const routing = usesDefaultRouting ? botDefaultChatRouting(target) : 'home'
  const openNewChat = routing === 'new'
  const perSourceIdentity =
    routing === 'per_source_session' ? await resolveSourceSessionBindingKey(source) : null
  // Keep the per-source token stable across create and reuse so same-turn bare retries dedupe.
  const sendLandsIn = inGroupScope
    ? landsIn
    : receiving.newChat || openNewChat
      ? BOT_REQUEST_NEW_CHAT_LANDING
      : perSourceIdentity
        ? botRequestPerSourceLanding(perSourceIdentity.scopeKey, perSourceIdentity.sourceKey)
        : landsIn
  return { openNewChat, perSourceIdentity, sendLandsIn }
}

async function resolveSourceSessionBindingKey(input: {
  runtime: OrcaRuntimeService
  acting: ActingSender
  callerSessionId?: string
  senderPaneKey: string | undefined
  pairedSender?: ActingMail['pairedSender']
  teammate?: ActingMail['teammate']
}): Promise<SourceSessionBindingIdentity | null> {
  if (input.teammate || input.pairedSender) {
    return null
  }
  await input.runtime.ensureStructuredAgentSessionHost().catch(() => undefined)
  const sessionId =
    (input.acting.sessionId && isOrcaSessionId(input.acting.sessionId)
      ? input.acting.sessionId
      : null) ??
    (input.callerSessionId && isOrcaSessionId(input.callerSessionId) ? input.callerSessionId : null)
  if (sessionId) {
    return {
      scopeKey: OWNER_SCOPE,
      sourceKey: `session:${canonicalOrcaSessionId(sessionId)}`
    }
  }
  const paneKey = input.senderPaneKey?.trim()
  if (paneKey) {
    return {
      scopeKey: OWNER_SCOPE,
      sourceKey: `pane:${paneKey}`
    }
  }
  return null
}

function resolveBoundChatReachDecision(
  reach: BotChatMailReach,
  store: AgentSessionRecordReader | null,
  boundChatId: string
): BoundChatReachDecision {
  if (reach.kind === 'reachable') {
    return { kind: 'reuse', sessionId: reach.sessionId }
  }
  if (reach.kind === 'closed') {
    return { kind: 'recreate' }
  }
  // Unreadable records return null from getRecord() while still present; never recreate over them.
  if (
    store !== null &&
    !store.isSessionUnreadable?.(boundChatId) &&
    !store.getRecord(boundChatId)
  ) {
    return { kind: 'recreate' }
  }
  return {
    kind: 'unavailable',
    reason: 'Orca cannot verify the bound side chat right now; try again in a moment.'
  }
}

export function deliverWithPerSourceSessionBinding<T>(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  target: Bot
  identity: SourceSessionBindingIdentity
  deliverToBoundChat: (address: string, held: HeldChat | null) => T
  createAndBindChat: (bindCreatedAddress: (address: string) => void) => Promise<T>
}): Promise<T> {
  const { runtime, db, target, identity } = args
  const bindingKey = {
    botId: target.id,
    scopeKey: identity.scopeKey,
    sourceKey: identity.sourceKey
  }
  const lockKey = `${target.id}\0${identity.scopeKey}\0${identity.sourceKey}`

  return runKeyedSerializedOperation(sourceBindingQueues, lockKey, async () => {
    const boundChatId = db.getBotSourceChatBinding(bindingKey)
    if (boundChatId) {
      const reach = await botChatMailReach(runtime, target, boundChatId)
      const decision = resolveBoundChatReachDecision(
        reach,
        readAgentSessionRecordStore(),
        boundChatId
      )
      if (decision.kind === 'reuse') {
        const held = await failureHeldChat(runtime, decision.sessionId, false)
        return args.deliverToBoundChat(sessionAddress(decision.sessionId), held)
      }
      if (decision.kind === 'unavailable') {
        throw new OrchestrationError('bot_chat_unavailable', decision.reason, {
          effectsApplied: false,
          retryable: true
        })
      }
    }

    return args.createAndBindChat((address) => {
      const createdSessionId = parseOrcaSessionAddress(address)
      if (!createdSessionId) {
        return
      }
      // Store the /clear root so future clears on the target side chat resolve cleanly.
      db.upsertBotSourceChatBinding(bindingKey, canonicalOrcaSessionId(createdSessionId))
    })
  })
}
