import { randomUUID } from 'node:crypto'
import { isOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address'
import { agentSessionLeaseMayBeHeld } from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import { isBotGroupMemberSession } from '../../../../shared/bots/bot-group'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  BotChatCleanup,
  BotChatDeleteClosed,
  type ClosedBotChat
} from '../../../../shared/rpc-contract/bots-params'
import {
  botChatLastActivityAt,
  isThreadLinkedChat,
  sideChatOwesNothingSync
} from '../../../bots/bot-finished-chat-close'
import { hasQueuedRecoverableSubmission } from '../../../bots/bot-finished-chat-eligibility'
import { sideChatBoundAutomations } from '../../../bots/bot-side-chat-active-runs'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  deleteOrcaChat,
  type ClosedChatAdmission
} from '../../../native-chat/chat-deletion/orca-chat-delete'
import { keptProviderRelay } from '../../../provider-relay/app-provider-relays'
import { providerRelayPlacedRun } from '../../../provider-relay/provider-relay-placed-records'
import { codexPooledRunFromRecord } from '../../../codex/app-server/shared-servers/codex-shared-server-kept-runs'
import { defineMethod, InvalidArgumentError, notShared, type RpcContext } from '../core'
import { isPersonRpcCaller } from '../callers/rpc-caller-identity'
import { defineLayoutWriteMethod } from '../layout-write-method'
import { namedOrCallerBot } from './bots-caller-bot'
import { readBotChatsNow } from './bots-chats'
import { requireStructuredCapability } from './structured-sessions/creation/structured-agent-session-gate'

type Candidate = ClosedBotChat & { updatedAt: number }
type Preview = { botId: string; idleBefore: number; expires: number; rows: Map<string, Candidate> }
const previewsByHost = new WeakMap<
  NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>,
  Map<string, Preview>
>()

type Selection = { botId: string; callerSessionId?: string }

function candidates(ctx: RpcContext, params: Selection, idleBefore: number): Candidate[] {
  const { runtime } = ctx
  const { bot, caller } = namedOrCallerBot(params, ctx)
  const host = getStructuredAgentSessionHost()
  if (
    !host ||
    host.deps.store.readOnly ||
    runtime.bots.list().filter((b) => b.folderWorkspaceId === bot.folderWorkspaceId).length !== 1
  ) {
    return []
  }
  return readBotChatsNow(runtime, bot, caller ?? null, true).flatMap((row) => {
    if (row.home || row.self || row.reason !== 'ended' || row.lastActivityAt > idleBefore) {
      return []
    }
    const record = host.deps.store.getRecord(row.id)
    if (
      !record ||
      record.conversationCommand ||
      record.lastTurn?.state !== 'settled' ||
      record.lastTurn.at !== row.lastActivityAt ||
      botChatLastActivityAt(record) > idleBefore ||
      record.location.workspaceId !== folderWorkspaceKey(bot.folderWorkspaceId) ||
      agentSessionLeaseMayBeHeld(record.lease) ||
      record.sleptAt !== undefined ||
      !host.deps.store.isSessionExplicitlyClosed(row.id) ||
      host.hasSession(row.id) ||
      host.deps.hasOpenDispatch?.(record) ||
      host.reads.subscriberCount(row.id) ||
      runtime.currentLocalStructuredSessionPresentation(row.id) !== null ||
      runtime.chatTabPeople(row.id).some((person) => person !== 'owner') ||
      isBotGroupMemberSession(row.id) ||
      keptProviderRelay(row.id) ||
      providerRelayPlacedRun(record) ||
      codexPooledRunFromRecord(record)
    ) {
      return []
    }
    return [
      {
        id: row.id,
        title: row.title,
        lastActivityAt: row.lastActivityAt,
        updatedAt: record.updatedAt
      }
    ]
  })
}

async function owesNothing(ctx: RpcContext, botId: string, id: string): Promise<boolean> {
  const { runtime } = ctx
  const host = getStructuredAgentSessionHost()
  if (!host || !isOrcaSessionId(id) || (await hasQueuedRecoverableSubmission(host, id))) {
    return false
  }
  const itemRevision = runtime.botItems.itemWrites.value
  const items = await runtime.botItems.existingStore()
  if (items && (await items.openInChats(botId, [id], 1)).total !== 0) {
    return false
  }
  const ids = new Set([id])
  return (
    runtime.botItems.itemWrites.value === itemRevision &&
    !isThreadLinkedChat(runtime, [id]) &&
    sideChatBoundAutomations(runtime.listAutomations(), botId, ids).length === 0 &&
    sideChatOwesNothingSync(runtime, botId, [id], ids)
  )
}

const preview = defineMethod({
  name: 'bots.chats.cleanupPreview',
  ...notShared('workspace'),
  params: BotChatCleanup,
  handler: async (params, ctx) => {
    await ctx.runtime.ensureStructuredAgentSessionHost()
    const host = getStructuredAgentSessionHost()
    if (!host || host.deps.store.readOnly) {
      throw new InvalidArgumentError('Chat storage is unavailable.')
    }
    const chats: Candidate[] = []
    const idleBefore = Date.now() - params.hours * 3600000 - 1
    for (const row of candidates(ctx, params, idleBefore).toReversed()) {
      if (await owesNothing(ctx, params.botId, row.id)) {
        chats.push(row)
      }
      if (chats.length === 50) {
        break
      }
    }
    const previewId = randomUUID()
    if (isPersonRpcCaller(ctx) && chats.length) {
      const previews = previewsByHost.get(host) ?? new Map<string, Preview>()
      previewsByHost.set(host, previews)
      if (previews.size >= 32) {
        previews.delete(previews.keys().next().value!)
      }
      previews.set(previewId, {
        botId: params.botId,
        idleBefore,
        expires: Date.now() + 600000,
        rows: new Map(chats.map((row) => [row.id, row]))
      })
    }
    return {
      previewId,
      chats: chats.map(({ id, title, lastActivityAt }) => ({ id, title, lastActivityAt }))
    }
  }
})

const remove = defineLayoutWriteMethod({
  name: 'bots.chats.deleteClosed',
  ...notShared('workspace'),
  params: BotChatDeleteClosed,
  handler: async (params, ctx) => {
    requireStructuredCapability(ctx)
    if (!isPersonRpcCaller(ctx)) {
      throw new InvalidArgumentError('Only the owner can delete chats in Orca.')
    }
    const host = getStructuredAgentSessionHost()
    const saved = host && previewsByHost.get(host)?.get(params.previewId)
    const confirm = saved?.rows.get(params.confirm)
    if (!saved || saved.botId !== params.botId || Date.now() >= saved.expires || !confirm) {
      throw new InvalidArgumentError('Preview chats again before deleting.')
    }
    saved.rows.delete(params.confirm)
    const { bot } = namedOrCallerBot(params, ctx)
    const admission: ClosedChatAdmission = {
      closed: {
        revision: confirm.updatedAt,
        idleBefore: saved.idleBefore,
        workspaceId: folderWorkspaceKey(bot.folderWorkspaceId)
      },
      allows: async () => {
        if (!(await owesNothing(ctx, params.botId, confirm.id))) {
          return false
        }
        return (
          host === getStructuredAgentSessionHost() &&
          candidates(ctx, { botId: params.botId }, saved.idleBefore).some(
            (row) =>
              row.id === confirm.id &&
              row.lastActivityAt === confirm.lastActivityAt &&
              row.updatedAt === confirm.updatedAt &&
              row.title === confirm.title
          )
        )
      }
    }
    return deleteOrcaChat(ctx.runtime, confirm.id, admission)
  }
})

export const BOT_CHAT_CLEANUP_METHODS = [preview, remove] as const
