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
import { localReplyAccount } from '../../external-conversations/local-connector-replies'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { writeStructuredAgentSessionOrcaNote } from '../../native-chat/agent-session-wire/structured-agent-session-orca-note'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  botChatMailReach,
  botChatTakingMail
} from '../../runtime/rpc/methods/bots/chats/chat-reach'
import { requireStructuredHost } from '../chats/bot-chat-session'
import { resolveBotItemRuntimeHostId } from './bot-item-answer-format'
import type { OriginThread } from './bot-item-question-origin-card'
import { BotItemChatCards } from './bot-item-chat-cards'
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
    enabled: () => runtime.requireStore().getSettings().experimentalSlackQuestionCards === true,
    linkOfChat: async (botId, chatId) => {
      const bot = runtime.bots.list().find((entry) => entry.id === botId)
      const live = bot ? await botChatTakingMail(runtime, bot, chatId) : null
      const store = runtime.requireStore()
      return live ? (findLinkForSession(store, live.sessionId)?.link ?? null) : null
    },
    runningTurn: (thread) =>
      runtime.getExternalConversationSeam()?.replyTarget(thread.paneKey)?.turnId ?? null,
    cloudFeatures: () => runtime.getConnectorCloud()?.cloudFeatures() ?? null,
    act: (request, proceed) => {
      const cloud = runtime.getConnectorCloud()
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
    reply: (body, proceed) => runtime.getConnectorCloud()?.reply(body, proceed) ?? null,
    signedOut: () => orcaCloudNeedsSignIn(runtime.getConnectorCloud()?.status()),
    note: async (botId, chatId, noteId, text) => {
      const bot = runtime.bots.list().find((entry) => entry.id === botId)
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
export function runtimeSlackDrainReplyPending(
  runtime: Pick<OrcaRuntimeService, 'getExternalConversationSeam' | 'getConnectorCloud'>
): (
  link: Pick<OriginThread, 'source' | 'externalId'> & { sessionId?: string; paneKey?: string }
) => Promise<boolean> {
  return async (link) => {
    const host = getStructuredAgentSessionHost()
    const work = link.sessionId ? host?.publishedWork(link.sessionId) : undefined
    if (work?.working || work?.activeTurn != null) {
      return true
    }
    if (link.paneKey && runtime.getExternalConversationSeam()?.turnBusy(link.paneKey)) {
      return true
    }
    const cloud = runtime.getConnectorCloud()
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
    // A local app's rows are its own account's, not the signed-in one's.
    const account = localReplyAccount(link) ?? cloud?.signedInAccount() ?? undefined
    const excludeDeliveryIds = cloud?.setAsideReplyIds()
    return await replies.unsentAnswer(link.sessionId, link, undefined, {
      ...(account === undefined ? {} : { account }),
      ...(excludeDeliveryIds?.length ? { excludeDeliveryIds } : {})
    })
  }
}

const liveLinkOfChat =
  (runtime: OrcaRuntimeService) =>
  async (botId: string, chatId: string): Promise<OriginThread | null | 'unavailable'> => {
    const bot = runtime.bots.list().find((entry) => entry.id === botId)
    if (!bot) {
      return null
    }
    const reach = await botChatMailReach(runtime, bot, chatId)
    if (reach.kind === 'unavailable') {
      return 'unavailable'
    }
    return reach.kind === 'reachable'
      ? (findLinkForSession(runtime.requireStore(), reach.sessionId)?.link ?? null)
      : null
  }

/** Question cards in Feishu / Lark and Telegram chats, over this runtime's own connections. */
export const runtimeBotItemChatCards = (runtime: OrcaRuntimeService): BotItemChatCards =>
  new BotItemChatCards({
    store: async () =>
      runtime.larkHost || runtime.telegramHost ? runtime.botItems.existingStore(false) : null,
    bot: (botId) => runtime.bots.list().find((entry) => entry.id === botId),
    linkOfChat: liveLinkOfChat(runtime),
    replyPending: runtimeSlackDrainReplyPending(runtime),
    accountOf: localReplyAccount,
    put: async ({ source, externalId }, card, ref) =>
      (await (source === 'lark' ? runtime.larkHost : runtime.telegramHost)?.bridge.putItemCard(
        externalId,
        card,
        ref
      )) ?? null,
    changed: (items) => runtime.botItems.changed(items),
    sendOwedMail: () =>
      void runtime.botItems
        .sendOwedMail()
        .catch((error: unknown) => console.warn('[bots] items: mailing a comment failed', error))
  })

/** Durable host-side drain wired to this runtime's bots store, live links, and connector cloud. */
export function runtimeBotItemSlackDrain(runtime: OrcaRuntimeService): BotItemSlackDrain {
  const origin = runtimeBotItemQuestionOrigin(runtime)
  return new BotItemSlackDrain({
    enabled: () => runtime.requireStore().getSettings().experimentalSlackQuestionCards === true,
    existingStore: () => runtime.botItems.existingStore(false),
    accountId: () => runtime.getConnectorCloud()?.signedInAccount() ?? null,
    knownAccountId: () => runtime.getConnectorCloud()?.knownAccount() ?? null,
    hostId: resolveBotItemRuntimeHostId,
    cloudFeatures: () => runtime.getConnectorCloud()?.cloudFeatures() ?? null,
    hasActiveHello: () => runtime.getConnectorCloud()?.hasActiveHello() === true,
    bot: (botId) => runtime.bots.list().find((entry) => entry.id === botId),
    linkOfChat: liveLinkOfChat(runtime),
    replyPending: runtimeSlackDrainReplyPending(runtime),
    sync: async (request, signal) =>
      (await runtime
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
  runtime.botItems.slackDrain?.dispose()
  runtime.botItems.slackDrain = slackDrain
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
