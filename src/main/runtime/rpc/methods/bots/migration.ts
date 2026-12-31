import {
  ChatMoveImport,
  ChatMovePlan,
  ChatMoveRequest
} from '#shared/rpc-contract/workspace-chat-migration'
import { workspaceCatalog } from '../../../../native-chat/migration/catalog'
import { moveWorkspaceChats, workspacePlan } from '../../../../native-chat/migration/send'
import { receiveWorkspaceChat } from '../../../../native-chat/migration/transfer'
import {
  MigrationImport,
  MigrationPeer,
  MigrationRequest
} from '#shared/rpc-contract/bot-migration'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../core'
import { receive } from '../../../../bots/migration/receive'
import { migrate } from '../../../../bots/migration/send'
import { getPublishedHostDescriptor } from '../../../hosts/platform-probe/host-descriptor'
import { callsForOwner } from './chats/chats-close'

async function installation(context: RpcContext, receiver = false) {
  const { caller, callerScope, runtime } = context
  if (
    !caller ||
    context.plugin ||
    (callerScope && callerScope.kind !== 'owner' && callerScope.kind !== 'runtime-paired') ||
    (callerScope?.kind === 'runtime-paired' && callerScope.browser) ||
    (receiver &&
      (caller.kind !== 'paired-device' ||
        caller.agent ||
        !context.pairedDeviceId ||
        caller.deviceId !== context.pairedDeviceId))
  ) {
    throw new InvalidArgumentError('Migration requires an authorized desktop pairing.')
  }
  if (
    !receiver &&
    !callsForOwner(context, context.orchestrationCompatibilityEvidence?.agentSessionId)
  ) {
    throw new InvalidArgumentError('Only the owner can move chats.')
  }
  const id =
    getPublishedHostDescriptor(runtime.parts.host.getRuntimeId())?.installationId ??
    (await runtime.parts.host.readStoreInstallationId())
  if (!id) {
    throw new InvalidArgumentError('No installation identity.')
  }
  return id
}
export const BOT_MIGRATION_METHODS = [
  defineMethod({
    name: 'chats.migration.destinations',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: MigrationPeer,
    handler: async ({ source }, ctx) => {
      const target = await installation(ctx, true)
      if (target === source) {
        throw new InvalidArgumentError('Choose another installation.')
      }
      return {
        installation: target,
        workspaces: (await workspaceCatalog(ctx.runtime, target)).map((e) => e.workspace)
      }
    }
  }),
  defineMethod({
    name: 'chats.migration.plan',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatMovePlan,
    handler: async ({ to, workspaceId }, ctx) =>
      (await workspacePlan(ctx.runtime, await installation(ctx), to, workspaceId)).plan
  }),
  defineMethod({
    name: 'chats.migration.accept',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatMoveImport,
    handler: async ({ source, raw }, ctx) => {
      const target = await installation(ctx, true)
      return receiveWorkspaceChat(ctx.runtime, ctx.pairedDeviceId!, source, target, raw)
    }
  }),
  defineMethod({
    name: 'chats.migrate',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatMoveRequest,
    handler: async (params, ctx) => moveWorkspaceChats(ctx.runtime, await installation(ctx), params)
  }),
  defineMethod({
    name: 'bots.migration.targets',
    params: null,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    handler: async (_, ctx) => {
      await installation(ctx)
      const hosts = ctx.runtime.parts.orchestration
      const result = []
      for (const { environmentId, name } of await hosts.listOrchestrationWorkerServers()) {
        if (!(await hosts.resolveOrchestrationWorkerServer(environmentId)).sharedHost) {
          result.push({ environmentId, name })
        }
      }
      return result
    }
  }),
  defineMethod({
    name: 'bots.migrate',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: MigrationRequest,
    handler: async (params, ctx) => migrate(ctx.runtime, params, await installation(ctx))
  }),
  defineMethod({
    name: 'bots.migration.peer',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: MigrationPeer,
    handler: async ({ source }, ctx) => {
      const target = await installation(ctx, true)
      if (target === source) {
        throw new InvalidArgumentError('Choose a different host.')
      }
      return { target, attachmentVersion: 1 }
    }
  }),
  defineMethod({
    name: 'bots.migration.import',
    permission: 'skills-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: MigrationImport,
    handler: async ({ source, raw }, ctx) => {
      const target = await installation(ctx, true)
      return (await receive(ctx.runtime, ctx.pairedDeviceId!, source, target, raw)) ?? null
    }
  })
]
