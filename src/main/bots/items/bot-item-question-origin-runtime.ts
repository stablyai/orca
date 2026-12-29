// Runtime wiring for Slack item-ask durable draining, answer admission, and legacy press handling.
import { orcaCloudNeedsSignIn } from '../../../shared/bots/hosts/host-orca-sign-in'
import type { ConnectorActionResponse } from '../../../shared/connector-action-contract'
import { ConnectorItemAskSyncResponse } from '../../../shared/connector-item-ask-contract'
import { CONNECTOR_PATHS } from '../../../shared/connectors/connector-cloud-paths'
import {
  postConnectorAction,
  type ConnectorActionRequest
} from '../../connector-cloud/connector-actions'
import { SIGNED_OUT, type ConnectorResult } from '../../connector-cloud/connector-cloud-request'
import type { ConnectorReplyBody } from '../../connector-cloud/connector-replies'
import { findLinkForSession } from '../../external-conversations/external-conversation-links'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { writeStructuredAgentSessionOrcaNote } from '../../native-chat/agent-session-wire/structured-agent-session-orca-note'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RuntimeBotsPart } from '../../runtime/agent-session/runtime-bots-part'
import {
  botChatMailReach,
  botChatTakingMail
} from '../../runtime/rpc/methods/bots/chats/chat-reach'
import { requireStructuredHost } from '../chats/bot-chat-session'
import { resolveBotItemRuntimeHostId } from './bot-item-answer-format'
import type { OriginThread } from './bot-item-question-origin-card'
import { BotItemSlackDrain } from './bot-item-slack-drain'
import { botMailSession } from '../chats/bot-mail-chat'

const ORIGIN_ACT_TIMEOUT_MS = 30_000

export type BotItemOriginRuntimeDeps = {
  enabled?: boolean | (() => boolean)
  linkOfChat: (botId: string, chatId: string) => Promise<OriginThread | null>
  runningTurn: (thread: OriginThread) => number | null
  cloudFeatures: () => ReadonlySet<string> | null
  act: (
    request: ConnectorActionRequest,
    proceed: () => boolean
  ) => Promise<ConnectorResult<ConnectorActionResponse>> | null
  reply: (
    body: ConnectorReplyBody,
    proceed: () => boolean
  ) => Promise<ConnectorResult<unknown>> | null
  signedOut: () => boolean
  note: (botId: string, chatId: string, noteId: string, text: string) => Promise<unknown>
  now?: () => number
}

export function runtimeBotItemQuestionOrigin(
  runtime: OrcaRuntimeService
): BotItemOriginRuntimeDeps {
  return {
    enabled: () =>
      runtime.parts.host.requireStore().getSettings().experimentalSlackQuestionCards === true,
    linkOfChat: async (botId, chatId) => {
      const bot = runtime.parts.bots.records.list().find((entry) => entry.id === botId)
      const live = bot ? await botChatTakingMail(runtime, bot, chatId) : null
      const store = runtime.parts.host.requireStore()
      return live ? (findLinkForSession(store, live.sessionId)?.link ?? null) : null
    },
    runningTurn: (thread) =>
      runtime.parts.bots.getExternalConversationSeam()?.replyTarget(thread.paneKey)?.turnId ?? null,
    cloudFeatures: () => runtime.parts.bots.getConnectorCloud()?.cloudFeatures() ?? null,
    act: (request, proceed) => {
      const cloud = runtime.parts.bots.getConnectorCloud()
      return cloud
        ? postConnectorAction(
            cloud,
            request,
            AbortSignal.timeout(ORIGIN_ACT_TIMEOUT_MS),
            Math.random,
            proceed
          )
        : null
    },
    reply: (body, proceed) => runtime.parts.bots.getConnectorCloud()?.reply(body, proceed) ?? null,
    signedOut: () => orcaCloudNeedsSignIn(runtime.parts.bots.getConnectorCloud()?.status()),
    note: async (botId, chatId, noteId, text) => {
      const bot = runtime.parts.bots.records.list().find((entry) => entry.id === botId)
      if (bot) {
        await writeStructuredAgentSessionOrcaNote(
          await requireStructuredHost(runtime),
          await botMailSession(runtime, bot, chatId),
          noteId,
          { kind: 'status', text }
        )
      }
    }
  }
}

/** Host-side pending-reply gate for `BotItemSlackDrain`: live work, settling turns, outbox, and journal. */
export function runtimeSlackDrainReplyPending(runtime: {
  parts: { bots: Pick<RuntimeBotsPart, 'getExternalConversationSeam' | 'getConnectorCloud'> }
}): (
  link: Pick<OriginThread, 'source' | 'externalId'> & { sessionId?: string; paneKey?: string }
) => Promise<boolean> {
  return async (link) => {
    const host = getStructuredAgentSessionHost()
    const work = link.sessionId ? host?.publishedWork(link.sessionId) : undefined
    if (work?.working || work?.activeTurn != null) {
      return true
    }
    if (link.paneKey && runtime.parts.bots.getExternalConversationSeam()?.turnBusy(link.paneKey)) {
      return true
    }
    const cloud = runtime.parts.bots.getConnectorCloud()
    if (cloud?.replyOrTurnEndPending(link)) {
      return true
    }
    if (!link.sessionId) {
      return false
    }
    const replies = host?.deps.store.connectorReplies()
    if (!replies) {
      throw new Error('structured_session_host_unavailable')
    }
    const account = cloud?.signedInAccount() ?? undefined
    const excludeDeliveryIds = cloud?.setAsideReplyIds()
    return await replies.unsentAnswer(link.sessionId, link, undefined, {
      ...(account === undefined ? {} : { account }),
      ...(excludeDeliveryIds?.length ? { excludeDeliveryIds } : {})
    })
  }
}

/** Durable host-side drain wired to this runtime's bots store, live links, and connector cloud. */
export function runtimeBotItemSlackDrain(runtime: OrcaRuntimeService): BotItemSlackDrain {
  const origin = runtimeBotItemQuestionOrigin(runtime)
  return new BotItemSlackDrain({
    enabled: () =>
      runtime.parts.host.requireStore().getSettings().experimentalSlackQuestionCards === true,
    existingStore: () => runtime.parts.bots.botItems.existingStore(false),
    accountId: () => runtime.parts.bots.getConnectorCloud()?.signedInAccount() ?? null,
    knownAccountId: () => runtime.parts.bots.getConnectorCloud()?.knownAccount() ?? null,
    hostId: resolveBotItemRuntimeHostId,
    cloudFeatures: () => runtime.parts.bots.getConnectorCloud()?.cloudFeatures() ?? null,
    hasActiveHello: () => runtime.parts.bots.getConnectorCloud()?.hasActiveHello() === true,
    bot: (botId) => runtime.parts.bots.records.list().find((entry) => entry.id === botId),
    linkOfChat: async (botId, chatId) => {
      const bot = runtime.parts.bots.records.list().find((entry) => entry.id === botId)
      if (!bot) {
        return null
      }
      const reach = await botChatMailReach(runtime, bot, chatId)
      if (reach.kind === 'unavailable') {
        return 'unavailable'
      }
      return reach.kind === 'reachable'
        ? (findLinkForSession(runtime.parts.host.requireStore(), reach.sessionId)?.link ?? null)
        : null
    },
    replyPending: runtimeSlackDrainReplyPending(runtime),
    sync: async (request, signal) =>
      (await runtime.parts.bots
        .getConnectorCloud()
        ?.call(CONNECTOR_PATHS.itemAsks, request, ConnectorItemAskSyncResponse, {
          signal,
          timeoutMs: ORIGIN_ACT_TIMEOUT_MS
        })) ?? SIGNED_OUT,
    note: origin.note
  })
}

/** Installs the durable Slack item-ask drain on `runtime`, watches its toggle, and starts recovery. */
export function installRuntimeBotItemSlackDrain(
  runtime: OrcaRuntimeService,
  store: {
    getSettings: () => { experimentalSlackQuestionCards?: boolean }
    onSettingsChanged?: (
      listener: (updates: unknown, settings: { experimentalSlackQuestionCards?: boolean }) => void
    ) => () => void
  }
): BotItemSlackDrain {
  const slackDrain = runtimeBotItemSlackDrain(runtime)
  runtime.parts.bots.botItems.slackDrain?.dispose()
  runtime.parts.bots.botItems.slackDrain = slackDrain
  let slackCardsEnabled = store.getSettings().experimentalSlackQuestionCards === true
  const stopSlackCardsWatch = store.onSettingsChanged?.((_updates, settings) => {
    const next = settings.experimentalSlackQuestionCards === true
    if (next !== slackCardsEnabled) {
      slackCardsEnabled = next
      if (!next) {
        void slackDrain.onDisabled()
      }
    }
  })
  if (stopSlackCardsWatch) {
    const disposeDrain = slackDrain.dispose
    slackDrain.dispose = () => {
      stopSlackCardsWatch()
      disposeDrain()
    }
  }
  void slackDrain.startRecovery()
  return slackDrain
}
