import {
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
import { requireInstalledStructuredHost } from './structured-sessions/creation/structured-agent-session-gate'

async function forPerson<T>(ctx: RpcContext, run: () => Promise<T>) {
  if (ctx.plugin || !isPersonCaller(ctx)) {
    throw new Error('chat_move_refused')
  }
  try {
    return await run()
  } catch (error) {
    if (
      error instanceof Error &&
      ['chat_move_too_large', 'chat_move_busy'].includes(error.message)
    ) {
      throw new Error(error.message)
    }
    throw new Error('chat_move_failed')
  }
}
export const CHAT_MOVE_METHODS = [
  defineMethod({
    name: 'chatMove.pack',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatMovePackParams,
    handler: ({ sessionId }, ctx) =>
      forPerson(ctx, async () => {
        const host = await requireInstalledStructuredHost(ctx, sessionId)
        const { location } = host.deps.store.requireWritableRecord(sessionId)
        const db = ctx.runtime.parts.orchestration.getOrchestrationDb()
        const root = createChatOrcaSessionIdResolver()(sessionId)
        if (
          location.wslDistro ||
          (location.workspaceKind !== 'git-worktree' &&
            !isFloatingWorkspaceId(location.workspaceId)) ||
          isBotGroupMemberSession(sessionId) ||
          botOfSession(ctx.runtime.parts.bots.records, sessionId, host) ||
          chatWorkerDispatches(sessionId, db).length ||
          db.dispatches.listDispatchesCreatedByAny({ orcaSessionIds: [root], paneKeys: [] }, 0)
            .length
        ) {
          throw new Error('chat_move_busy')
        }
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
