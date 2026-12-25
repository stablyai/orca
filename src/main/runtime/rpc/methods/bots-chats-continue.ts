// Local RPC: `bots.chats.continueInConnector` — push a native Bot chat into the owner's paired local IM DM topic.
import { isNativeChatAgent } from '../../../../shared/agent-launch/permissions/agent-chat-permission-support'
import { isOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address'
import { actsForOwner } from '../../../../shared/bots/access/bot-acts-for'
import { BOT_CHAT_ID_PREFIX } from '../../../../shared/bots/chats/bot-chat-row'
import { botShareAskerOf } from '../../../../shared/bots/chats/bot-home-of'
import { BotChatContinueInConnector } from '../../../../shared/rpc-contract/bots-params'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { readBotConversationActsFor } from '../../../bots/access/bot-conversation-acts-for'
import { LOOK_AROUND_REFUSAL } from '../../../bots/bot-look-around-policy'
import { botOfSession } from '../../../bots/chats/bot-session-tabs'
import { botShareScopeOf } from '../../../bots/team-share/bot-share-chats'
import {
  continueNativeChatInConnector,
  ContinueInConnectorError,
  type ContinueInConnectorResult
} from '../../../local-connectors/continue-in-connector'
import {
  enqueueCapturedSessionTurnReply,
  watchSessionTurnCompletion
} from '../../../local-connectors/continue-in-connector-capture'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { ensurePersistedStructuredAgentSessionHostUnlessRefused } from '../../agent-session/installation/structured-agent-session-host-refusal'
import { sessionCallerOf } from '../../orchestration/addressing/orchestration-caller-identity'
import { createCanonicalOrcaSessionResolver } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  createLineageRunningSessionResolver,
  readAgentSessionRecordStore
} from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import { readSessionParties } from '../../orchestration/addressing/session-party-reader'
import { localSessionParty } from '../../orchestration/mailbox/routing/structured-session-mail-address'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { defineMethod, InvalidArgumentError, notShared, type RpcContext } from '../core'
import { botNamed, namedOrCallerBot } from './bots-caller-bot'
import { botChatMailReach } from './bots-chat-reach'
import { readFirstMessageActsFor } from './orchestration/messaging/bot-first-message-acts-for'

function stripChatPrefix(raw: string): string {
  const trimmed = raw.trim()
  return trimmed.startsWith(BOT_CHAT_ID_PREFIX) ? trimmed.slice(BOT_CHAT_ID_PREFIX.length) : trimmed
}

function isWorkerSubSession(
  runtime: OrcaRuntimeService,
  canonicalId: string,
  liveSessionId: string
): boolean {
  const recordStore = readAgentSessionRecordStore()
  const db = runtime.getOrchestrationDb()
  if (recordStore) {
    const running = createLineageRunningSessionResolver(recordStore)
    const parties = readSessionParties(db, [canonicalId, liveSessionId])
    const party = localSessionParty(running(liveSessionId), parties, recordStore)
    if (party && party.terminalHandle !== null) {
      return true
    }
  }
  const activeCanonical = db.dispatchLookup.getActiveDispatchMailboxOwners(
    `orca_session_id:${canonicalId}`
  )
  if (activeCanonical.length > 0) {
    return true
  }
  if (liveSessionId !== canonicalId) {
    const activeLive = db.dispatchLookup.getActiveDispatchMailboxOwners(
      `orca_session_id:${liveSessionId}`
    )
    if (activeLive.length > 0) {
      return true
    }
  }
  return false
}

function assertLocalCallerAllowed(context: RpcContext): void {
  if (context.pairedDeviceId !== undefined || botShareScopeOf(context) !== null) {
    throw new InvalidArgumentError(
      'Only the local host owner can continue a native bot chat in IM.'
    )
  }
  const kind = context.caller?.kind
  if (kind !== 'desktop' && kind !== 'local-cli') {
    throw new InvalidArgumentError(
      'Only the desktop UI or local CLI on this host can continue a native bot chat in IM.'
    )
  }
  if (context.plugin !== undefined) {
    throw new InvalidArgumentError('Plugins cannot continue a native bot chat in IM.')
  }
}

function resolveAuthorizedBotAndCaller(
  params: { botId?: string; bot?: string; callerSessionId?: string },
  context: RpcContext
) {
  const { runtime } = context
  const verifiedCaller = sessionCallerOf(context.orchestrationCaller)
  if (context.orchestrationCaller !== undefined && !verifiedCaller) {
    throw new InvalidArgumentError(
      'Only the local owner or a verified bot chat session can continue a chat in IM.'
    )
  }
  const isLocalCli = context.caller?.kind === 'local-cli'
  if (isLocalCli) {
    if (!verifiedCaller && params.callerSessionId !== undefined) {
      throw new InvalidArgumentError(
        'Unverified callerSessionId is not accepted for local CLI continue.'
      )
    }
    if (
      verifiedCaller &&
      params.callerSessionId !== undefined &&
      params.callerSessionId !== verifiedCaller.sessionId
    ) {
      throw new InvalidArgumentError(
        'Declared callerSessionId does not match the verified caller session.'
      )
    }
  }
  const effectiveCallerSessionId = isLocalCli
    ? verifiedCaller?.sessionId
    : (verifiedCaller?.sessionId ?? params.callerSessionId)
  const resolved = params.bot
    ? {
        bot: botNamed(runtime, params.bot),
        caller: effectiveCallerSessionId,
        callerBot: effectiveCallerSessionId
          ? botOfSession(runtime.bots, effectiveCallerSessionId)
          : null
      }
    : namedOrCallerBot(
        {
          ...(params.botId ? { botId: params.botId } : {}),
          ...(effectiveCallerSessionId ? { callerSessionId: effectiveCallerSessionId } : {})
        },
        context
      )
  const { bot, caller, callerBot } = resolved
  if (caller && runtime.lookAround?.botOfLook(caller)) {
    throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
  }
  const botHomeWorkspace = folderWorkspaceKey(bot.folderWorkspaceId)
  if (isLocalCli && verifiedCaller) {
    if (verifiedCaller.workspaceId !== botHomeWorkspace) {
      throw new InvalidArgumentError(
        `Caller session does not belong to ${bot.name}; cross-bot continue is not allowed.`
      )
    }
    if (callerBot && callerBot.id !== bot.id) {
      throw new InvalidArgumentError(
        `Caller session belongs to ${callerBot.name}, not ${bot.name}; cross-bot continue is not allowed.`
      )
    }
  }
  return { bot, caller, verifiedCaller }
}

export const BOT_CHATS_CONTINUE_METHOD = defineMethod({
  name: 'bots.chats.continueInConnector',
  ...notShared('workspace'),
  params: BotChatContinueInConnector,
  handler: async (params, context): Promise<ContinueInConnectorResult> => {
    const { runtime } = context
    assertLocalCallerAllowed(context)
    runtime.bots.assertEnabled()

    const { bot, caller, verifiedCaller } = resolveAuthorizedBotAndCaller(params, context)

    const rawChat = params.chatId?.trim() || caller
    if (!rawChat) {
      throw new InvalidArgumentError(
        'Missing --chat <id>, or run `orca bot chats continue` from the bot chat you want to continue.'
      )
    }
    const strippedChat = stripChatPrefix(rawChat)
    if (!isOrcaSessionId(strippedChat)) {
      throw new InvalidArgumentError(`Invalid chat id: ${rawChat}`)
    }

    await ensurePersistedStructuredAgentSessionHostUnlessRefused(() =>
      runtime.ensureStructuredAgentSessionHost()
    ).catch(() => undefined)

    const recordStore = readAgentSessionRecordStore()
    const resolveCanonical = recordStore
      ? createCanonicalOrcaSessionResolver(recordStore)
      : (id: string) => id
    const canonicalId = resolveCanonical(strippedChat)
    if (verifiedCaller) {
      const canonicalCallerId = resolveCanonical(verifiedCaller.sessionId)
      if (canonicalId !== canonicalCallerId) {
        throw new InvalidArgumentError('A bot chat session can only continue its own chat in IM.')
      }
    }

    const reach = await botChatMailReach(runtime, bot, canonicalId)
    if (reach.kind !== 'reachable') {
      throw new InvalidArgumentError(
        reach.kind === 'closed'
          ? `Chat ${canonicalId} is closed and cannot be continued in IM.`
          : `${bot.name} has no active chat ${canonicalId}.`
      )
    }
    const liveSessionId = reach.sessionId
    if (isWorkerSubSession(runtime, canonicalId, liveSessionId)) {
      throw new InvalidArgumentError('Worker sub-sessions cannot be continued in IM.')
    }

    let recordedActsFor = readBotConversationActsFor(runtime, canonicalId)
    if (!recordedActsFor) {
      const host = getStructuredAgentSessionHost()
      const db = runtime.getOrchestrationDb()
      if (host && db) {
        const first = await readFirstMessageActsFor(
          db,
          host.journalReads(canonicalId),
          null,
          (accountId) => botShareAskerOf(bot, accountId).name ?? null
        ).catch(() => null)
        if (first) {
          db.botConversationActsFor.recordBotConversationActsFor(canonicalId, { actsFor: first })
          recordedActsFor = { actsFor: first }
        }
      }
    }
    if (!recordedActsFor || !actsForOwner(recordedActsFor.actsFor)) {
      throw new InvalidArgumentError('Only the bot owner’s native chats can be continued in IM.')
    }

    const liveRecord = recordStore?.getRecord(liveSessionId) ?? recordStore?.getRecord(canonicalId)
    const agent =
      liveRecord?.provider && isNativeChatAgent(liveRecord.provider)
        ? liveRecord.provider
        : bot.agent
    const store = runtime.requireStore()

    try {
      return await continueNativeChatInConnector(
        {
          store,
          getSeam: () => runtime.getExternalConversationSeam(),
          larkHost: runtime.larkHost,
          larkHostLifecycle: runtime.larkHostLifecycle,
          getOrchestrationDb: () => runtime.getOrchestrationDb(),
          readJournal: async (id) =>
            (await getStructuredAgentSessionHost()?.journalReads(id)) ?? null,
          watchTurnCompletion: watchSessionTurnCompletion,
          enqueueCapturedTurnReply: enqueueCapturedSessionTurnReply,
          notifyConversationLinked: () =>
            runtime.notifyBotsChanged({ botIds: [bot.id], kinds: ['threads'] })
        },
        {
          bot,
          sessionId: liveSessionId,
          lineageSessionIds: [canonicalId, liveSessionId],
          agent,
          record: liveRecord,
          channel: params.channel,
          ...(params.appId ? { appId: params.appId } : {}),
          signal: context.signal
        }
      )
    } catch (error) {
      if (error instanceof ContinueInConnectorError) {
        throw new InvalidArgumentError(error.message)
      }
      throw error
    }
  }
})
