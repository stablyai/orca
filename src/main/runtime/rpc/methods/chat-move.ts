import { resolveOrchestrationParty } from '../../orchestration/addressing/orchestration-party'
import { roleMailboxesOf } from '../../orchestration/addressing/role-mailbox-reader'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { orchestrationDbClassLoading } from '../../orchestration/db/orchestration-db-class'
import { randomUUID } from 'node:crypto'
import { structuredAgentSessionCreateParams } from '#shared/agent-session/lifecycle/operations/structured-agent-session-create'
import { callerTabPerson } from '../../../bots/team-share/teammate-rules'
import { chatAuthorOf } from '../../../bots/team-share/bot-share-chats'
import {
  requireInstalledStructuredHost,
  structuredCallerFor,
  requireStructuredAgentAudience
} from './structured-sessions/creation/structured-agent-session-gate'
import {
  prepareStructuredAgentSessionCreateForWorktree,
  commitStructuredAgentSessionCreate
} from './structured-sessions/creation/structured-agent-session-create'
import {
  ChatMoveCreateParams,
  ChatMoveIdentity,
  ChatMoveLockParams,
  ChatMoveFinishParams,
  ChatMoveDiscardParams,
  ChatMovePackParams,
  ChatMoveReadParams,
  ChatMoveStageParams
} from '#shared/rpc-contract/chat-move/chat-move-params'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { isFloatingWorkspaceId } from '#shared/workspace/identity/floating-workspace-worktree'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group-member-session'
import { botOfSession } from '../../../bots/chats/bot-session-tabs'
import { createChatOrcaSessionIdResolver } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { chatWorkerDispatches } from '../../orchestration/workers/turn-stops/chat-worker-error-escalation'
import { loadOrCreateHostInstallationId } from '../../hosts/platform-probe/host-descriptor'
import {
  discardChatFile,
  packChat,
  readChatChunk,
  stageChatChunk
} from '../../../native-chat/agent-session-journal/forks/chat-move-file'
import { defineMethod, type RpcContext } from '../core'
import { isPersonCaller } from './orchestration/access/worker-approval-access'

async function forPerson<T>(ctx: RpcContext, run: () => Promise<T>) {
  if (ctx.plugin || !isPersonCaller(ctx)) {
    throw new Error('chat_move_refused')
  }
  try {
    return await run()
  } catch (error) {
    if (
      error instanceof Error &&
      ['chat_move_too_large', 'chat_move_busy', 'chat_move_changed'].includes(error.message)
    ) {
      throw new Error(error.message)
    }
    throw new Error('chat_move_failed')
  }
}

export function chatMoveMailCheck(db: OrchestrationDb, root: string) {
  const party = resolveOrchestrationParty(`orca_session_id:${root}`, db)
  return () =>
    [party.address, ...roleMailboxesOf(db, party)].some((box) => db.inbox.hasUnreadMessages(box))
}

type Host = Awaited<ReturnType<typeof requireInstalledStructuredHost>>
async function checkSource(ctx: RpcContext, host: Host, sessionId: string) {
  const loading = orchestrationDbClassLoading()
  if (loading) {
    await loading
  }
  const { location } = host.deps.store.requireWritableRecord(sessionId)
  const db = ctx.runtime.parts.orchestration.getOrchestrationDb()
  const root = createChatOrcaSessionIdResolver()(sessionId)
  const hasUnreadMail = chatMoveMailCheck(db, root)
  if (
    location.wslDistro ||
    (location.workspaceKind !== 'git-worktree' && !isFloatingWorkspaceId(location.workspaceId)) ||
    isBotGroupMemberSession(sessionId) ||
    botOfSession(ctx.runtime.parts.bots.records, sessionId, host) ||
    hasUnreadMail() ||
    chatWorkerDispatches(sessionId, db).length ||
    db.dispatches.listDispatchesCreatedByAny({ orcaSessionIds: [root], paneKeys: [] }, 0).length
  ) {
    throw new Error('chat_move_busy')
  }
  return hasUnreadMail
}

async function moveHost(ctx: RpcContext, identity: ChatMoveIdentity, side: 'source' | 'target') {
  const local = await loadOrCreateHostInstallationId(getAppEnvironment().getPath('userData'))
  if (
    identity.installationId === identity.targetInstallationId ||
    (side === 'source' ? identity.installationId : identity.targetInstallationId) !== local
  ) {
    throw new Error('chat_move_wrong_host')
  }
  return requireInstalledStructuredHost(ctx, side === 'source' ? identity.sessionId : undefined)
}

async function targetAnswer(host: Host, identity: ChatMoveIdentity, action: 'decision' | 'cancel') {
  return host.serialize(identity.targetSessionId, async () => {
    const answer = await host.deps.store.moveChat({ action, identity })
    if (answer !== 'arrived' && answer !== 'cancelled' && answer !== 'absent') {
      throw new Error('chat_move_failed')
    }
    return answer
  })
}

export const CHAT_MOVE_METHODS = [
  defineMethod({
    name: 'chatMove.lock',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatMoveLockParams,
    handler: (params, ctx) =>
      forPerson(ctx, async () => {
        const { proof, label, ...identity } = params
        const host = await moveHost(ctx, identity, 'source')
        const { sessionId } = identity
        return host.serialize(sessionId, async () => {
          const lock = () => host.deps.store.moveChat({ action: 'lock', identity, proof, label })
          const state = host.deps.store.chatMove(sessionId)
            ? await lock()
            : await host.withClosedMoveJournal(sessionId, async () => {
                const hasUnreadMail = await checkSource(ctx, host, sessionId)
                const saved = await lock()
                // Mail can land while the journal worker saves the lock.
                if (saved === 'locked' && hasUnreadMail()) {
                  const released = await host.deps.store.moveChat({ action: 'release', identity })
                  if (released !== 'released') {
                    throw new Error('chat_move_changed')
                  }
                  throw new Error('chat_move_busy')
                }
                return saved
              })
          if (state !== 'locked' && state !== 'moved') {
            throw new Error('chat_move_changed')
          }
          return { state }
        })
      })
  }),
  defineMethod({
    name: 'chatMove.finish',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatMoveFinishParams,
    handler: (params, ctx) =>
      forPerson(ctx, async () => {
        const { answer, ...identity } = params
        const host = await moveHost(ctx, identity, 'source')
        return host.serialize(identity.sessionId, async () => {
          const { sessionId } = identity
          const finish = () =>
            host.deps.store.moveChat({
              action: answer === 'cancelled' ? 'release' : 'finish',
              identity
            })
          const state =
            answer === 'cancelled' &&
            host.hasSession(sessionId) &&
            host.deps.store.chatMove(sessionId)?.state === 'locked'
              ? await host.withClosedMoveJournal(sessionId, finish)
              : await finish()
          if (state !== 'released' && state !== 'moved') {
            throw new Error('chat_move_changed')
          }
          return { state }
        })
      })
  }),
  defineMethod({
    name: 'chatMove.decision',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatMoveIdentity,
    handler: (params, ctx) =>
      forPerson(ctx, async () => {
        const host = await moveHost(ctx, params, 'target')
        return { ...params, answer: await targetAnswer(host, params, 'decision') }
      })
  }),
  defineMethod({
    name: 'chatMove.cancel',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatMoveIdentity,
    handler: (params, ctx) =>
      forPerson(ctx, async () => {
        const host = await moveHost(ctx, params, 'target')
        return { ...params, answer: await targetAnswer(host, params, 'cancel') }
      })
  }),
  defineMethod({
    name: 'chatMove.create',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatMoveCreateParams,
    handler: (params, ctx) =>
      forPerson(ctx, async () => {
        const { file, label, agent, worktree, options, name, ...identity } = params
        const host = await moveHost(ctx, identity, 'target')
        const answer = await targetAnswer(host, identity, 'decision')
        if (answer !== 'absent') {
          return { ...identity, answer }
        }
        requireStructuredAgentAudience(ctx, agent)
        const caller = structuredCallerFor(ctx)
        const runtime = ctx.runtime
        const { envelope } = structuredAgentSessionCreateParams({
          sessionId: identity.targetSessionId,
          worktree,
          agent,
          options,
          randomUuid: randomUUID
        })
        const prepared = await prepareStructuredAgentSessionCreateForWorktree({
          runtime,
          ensureHost: async () => host,
          caller,
          agent,
          worktree,
          options,
          envelope,
          atRest: true,
          userConversationName: name
        })
        const { installationId, sessionId } = identity
        prepared.attachParams.move = { file, movedFrom: { installationId, sessionId, label } }
        await commitStructuredAgentSessionCreate({
          runtime,
          caller,
          prepared,
          activate: false,
          person: callerTabPerson(ctx.callerScope),
          stampsActsFor: true,
          author: chatAuthorOf(ctx.callerScope)
        })
        const final = await targetAnswer(host, identity, 'decision')
        if (final === 'absent') {
          throw new Error('chat_move_failed')
        }
        return { ...identity, answer: final }
      })
  }),
  defineMethod({
    name: 'chatMove.pack',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatMovePackParams,
    handler: ({ sessionId }, ctx) =>
      forPerson(ctx, async () => {
        const host = await requireInstalledStructuredHost(ctx, sessionId)
        await checkSource(ctx, host, sessionId)
        return packChat(
          host.deps.journalDatabase,
          sessionId,
          await loadOrCreateHostInstallationId(getAppEnvironment().getPath('userData'))
        )
      })
  }),
  defineMethod({
    name: 'chatMove.readChunk',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatMoveReadParams,
    handler: ({ file, offset }, ctx) =>
      forPerson(ctx, async () =>
        readChatChunk(
          (await requireInstalledStructuredHost(ctx)).deps.journalDatabase.stateDirectory,
          file,
          offset
        )
      )
  }),
  defineMethod({
    name: 'chatMove.stageChunk',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatMoveStageParams,
    handler: ({ file, offset, data }, ctx) =>
      forPerson(ctx, async () =>
        stageChatChunk(
          (await requireInstalledStructuredHost(ctx)).deps.journalDatabase.stateDirectory,
          file,
          offset,
          data
        )
      )
  }),
  defineMethod({
    name: 'chatMove.discard',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatMoveDiscardParams,
    handler: ({ file }, ctx) =>
      forPerson(ctx, async () => {
        const { stateDirectory } = (await requireInstalledStructuredHost(ctx)).deps.journalDatabase
        await discardChatFile(stateDirectory, file)
        return {}
      })
  })
]
