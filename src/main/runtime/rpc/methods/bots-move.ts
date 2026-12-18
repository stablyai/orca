// Owner-only RPC handlers for cross-computer bot migration (`bots.move.*`).
import {
  BotMoveAbort,
  BotMoveActivate,
  BotMoveConfirm,
  BotMoveDeleteMovedSource,
  BotMoveDismissChecklist,
  BotMoveFinalize,
  BotMovePreflight,
  BotMovePrepare,
  BotMoveReadChunk,
  BotMoveReclaimToken,
  BotMoveSnapshot,
  BotMoveStage,
  BotMoveStageChunk,
  BotMoveState,
  BotMoveVerify
} from '../../../../shared/rpc-contract/bots-move-params'
import {
  abortBotMoveSource,
  deleteMovedSourceBot,
  finalizeBotMoveSource,
  preflightBotMoveSource,
  prepareBotMoveSource,
  readBotMoveChunkSource,
  snapshotBotMoveSource
} from '../../../bots/migration/bot-migration-export'
import {
  abortBotMoveDestination,
  activateBotMoveDestination,
  confirmBotMoveDestination,
  reclaimBotMoveTransferToken,
  stageBotMoveChunkDestination,
  stageBotMoveDestination,
  verifyBotMoveDestination
} from '../../../bots/migration/bot-migration-import'
import { createBotControllerMigration } from '../../../bots/migration/bot-controller-migration'
import {
  resolveHostMigrationSummary,
  resolveMigrationJournal
} from '../../../bots/migration/bot-migration-host-info'
import { isAgentRpcCaller } from '../callers/rpc-caller-identity'
import { defineMethod, InvalidArgumentError, notShared, type RpcContext } from '../core'

function assertMoveOwner(context: RpcContext): void {
  const refusal = 'Only the computer owner can move bots between computers.'
  if (
    !context.caller ||
    context.plugin ||
    context.clientKind === 'mobile' ||
    context.callerScope?.kind === 'mobile' ||
    context.callerScope?.kind === 'bot-share' ||
    context.orchestrationCaller !== undefined ||
    isAgentRpcCaller(context.caller)
  ) {
    throw new InvalidArgumentError(refusal)
  }
}

export const BOT_MOVE_METHOD_MAP = {
  preflight: defineMethod({
    name: 'bots.move.preflight',
    ...notShared('workspace'),
    params: BotMovePreflight,
    handler: async (params, context) => {
      assertMoveOwner(context)
      return preflightBotMoveSource(context.runtime, params.botId)
    }
  }),
  prepare: defineMethod({
    name: 'bots.move.prepare',
    ...notShared('workspace'),
    params: BotMovePrepare,
    handler: async (params, context) => {
      assertMoveOwner(context)
      return prepareBotMoveSource(context.runtime, params)
    }
  }),
  snapshot: defineMethod({
    name: 'bots.move.snapshot',
    ...notShared('workspace'),
    params: BotMoveSnapshot,
    handler: async (params, context) => {
      assertMoveOwner(context)
      return snapshotBotMoveSource(context.runtime, params)
    }
  }),
  readChunk: defineMethod({
    name: 'bots.move.readChunk',
    ...notShared('workspace'),
    params: BotMoveReadChunk,
    handler: async (params, context) => {
      assertMoveOwner(context)
      return readBotMoveChunkSource(context.runtime, params)
    }
  }),
  stage: defineMethod({
    name: 'bots.move.stage',
    ...notShared('workspace'),
    params: BotMoveStage,
    handler: async (params, context) => {
      assertMoveOwner(context)
      return stageBotMoveDestination(context.runtime, params)
    }
  }),
  stageChunk: defineMethod({
    name: 'bots.move.stageChunk',
    ...notShared('workspace'),
    params: BotMoveStageChunk,
    handler: async (params, context) => {
      assertMoveOwner(context)
      return stageBotMoveChunkDestination(context.runtime, params)
    }
  }),
  verify: defineMethod({
    name: 'bots.move.verify',
    ...notShared('workspace'),
    params: BotMoveVerify,
    handler: async (params, context) => {
      assertMoveOwner(context)
      return verifyBotMoveDestination(context.runtime, params)
    }
  }),
  confirm: defineMethod({
    name: 'bots.move.confirm',
    ...notShared('workspace'),
    params: BotMoveConfirm,
    handler: async (params, context) => {
      assertMoveOwner(context)
      return confirmBotMoveDestination(context.runtime, params)
    }
  }),
  finalize: defineMethod({
    name: 'bots.move.finalize',
    ...notShared('workspace'),
    params: BotMoveFinalize,
    handler: async (params, context) => {
      assertMoveOwner(context)
      return finalizeBotMoveSource(context.runtime, params)
    }
  }),
  activate: defineMethod({
    name: 'bots.move.activate',
    ...notShared('workspace'),
    params: BotMoveActivate,
    handler: async (params, context) => {
      assertMoveOwner(context)
      return activateBotMoveDestination(context.runtime, params)
    }
  }),
  abort: defineMethod({
    name: 'bots.move.abort',
    ...notShared('workspace'),
    params: BotMoveAbort,
    handler: async (params, context) => {
      assertMoveOwner(context)
      const [source, destination] = await Promise.all([
        abortBotMoveSource(context.runtime, params),
        abortBotMoveDestination(context.runtime, params)
      ])
      return { source, destination }
    }
  }),
  state: defineMethod({
    name: 'bots.move.state',
    ...notShared('workspace'),
    params: BotMoveState,
    handler: async (params, context) => {
      assertMoveOwner(context)
      const [host, entries] = await Promise.all([
        resolveHostMigrationSummary(context.runtime),
        resolveMigrationJournal(context.runtime).listViews({
          ...(params.moveId ? { moveId: params.moveId } : {}),
          ...(params.botId ? { botId: params.botId } : {})
        })
      ])
      return { host, entries }
    }
  }),
  reclaimToken: defineMethod({
    name: 'bots.move.reclaimToken',
    ...notShared('workspace'),
    params: BotMoveReclaimToken,
    handler: async (params, context) => {
      assertMoveOwner(context)
      return reclaimBotMoveTransferToken(context.runtime, params)
    }
  }),
  dismissChecklist: defineMethod({
    name: 'bots.move.dismissChecklist',
    ...notShared('workspace'),
    params: BotMoveDismissChecklist,
    handler: async (params, context) => {
      assertMoveOwner(context)
      const updated = await createBotControllerMigration(context.runtime.bots).applyMoveState(
        params.botId,
        (current) => ({
          paused: current.paused,
          move: current.move
            ? {
                ...current.move,
                checklistDismissedAt: Date.now(),
                updatedAt: Date.now()
              }
            : undefined
        })
      )
      return { bot: updated }
    }
  }),
  deleteMovedSource: defineMethod({
    name: 'bots.move.deleteMovedSource',
    ...notShared('workspace'),
    params: BotMoveDeleteMovedSource,
    handler: async (params, context) => {
      assertMoveOwner(context)
      return deleteMovedSourceBot(context.runtime, params)
    }
  })
} as const

export const BOT_MOVE_METHODS = [
  BOT_MOVE_METHOD_MAP.preflight,
  BOT_MOVE_METHOD_MAP.prepare,
  BOT_MOVE_METHOD_MAP.snapshot,
  BOT_MOVE_METHOD_MAP.readChunk,
  BOT_MOVE_METHOD_MAP.stage,
  BOT_MOVE_METHOD_MAP.stageChunk,
  BOT_MOVE_METHOD_MAP.verify,
  BOT_MOVE_METHOD_MAP.confirm,
  BOT_MOVE_METHOD_MAP.finalize,
  BOT_MOVE_METHOD_MAP.activate,
  BOT_MOVE_METHOD_MAP.abort,
  BOT_MOVE_METHOD_MAP.state,
  BOT_MOVE_METHOD_MAP.reclaimToken,
  BOT_MOVE_METHOD_MAP.dismissChecklist,
  BOT_MOVE_METHOD_MAP.deleteMovedSource
] as const
