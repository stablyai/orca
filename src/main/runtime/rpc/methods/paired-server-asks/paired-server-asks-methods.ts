// What a person on this computer, its phone, or a window paired to it does about asks from agents
// on servers this computer is paired to: answer a server's one prompt, and turn each server's switch
// on or off.
import { defineMethod, type RpcContext } from '../../core'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { isPersonCaller } from '../orchestration/access/worker-approval-access'
import {
  knownServerAsksSupport,
  knownServerPlatform,
  readServerAsksSupport
} from '../../../orchestration/federation/paired-server-asks/paired-server-asks-pull'
import {
  decidePairedServerAsk,
  setPairedServerAgentAccess
} from '../../../orchestration/federation/paired-server-asks/paired-server-ask-decisions'
import {
  getPairedServerAccess,
  listPairedServerAsks,
  listPairedServerPrompts
} from '../../../orchestration/db/federation/paired-server-asks-store'
import {
  PairedServerAskDecideParams,
  PairedServerAskListParams,
  PairedServerServersParams,
  PairedServerSetAccessParams,
  type PairedServerListItem
} from '#shared/rpc-contract/paired-server-asks-params'
import { pairedServerLabel } from '../../../orchestration/federation/paired-server-asks/paired-server-display-name'

function requirePerson(ctx: RpcContext, what: string): void {
  if (!isPersonCaller(ctx)) {
    throw new OrchestrationError(
      'approval_requires_person',
      `Only a person on this computer, its phone or a window paired to it can ${what}.`,
      { effectsApplied: false }
    )
  }
}

/** Each server's name as this computer's own catalog has it, never as the server reports it. */
async function serverNames(
  ctx: RpcContext,
  environmentIds: readonly string[]
): Promise<Map<string, string | null>> {
  const names = await Promise.all(
    [...new Set(environmentIds)].map(
      async (environmentId) =>
        [
          environmentId,
          await ctx.runtime.parts.orchestration
            .resolveOrchestrationWorkerServer(environmentId)
            .then((server) => pairedServerLabel(server).name)
            .catch(() => null)
        ] as const
    )
  )
  return new Map(names)
}

/** One paired server's row: its key and switch, and whether its Orca can send asks as read so far.
 *  An unread one is read in the background, so the next read knows. */
async function pairedServerItem(
  ctx: RpcContext,
  entry: { environmentId: string; name: string }
): Promise<PairedServerListItem> {
  const server = await ctx.runtime.parts.orchestration
    .resolveOrchestrationWorkerServer(entry.environmentId)
    .catch(() => null)
  if (!server) {
    return {
      environmentId: entry.environmentId,
      serverName: entry.name,
      serverKey: null,
      platform: null,
      access: null,
      supported: null
    }
  }
  const support = knownServerAsksSupport(ctx.runtime, server)
  if (support === undefined) {
    void readServerAsksSupport(ctx.runtime, server).catch(() => undefined)
  }
  const label = pairedServerLabel(server)
  return {
    environmentId: entry.environmentId,
    serverName: label.name,
    ...(label.sharedAgentName ? { sharedAgentName: label.sharedAgentName } : {}),
    serverKey: server.peerFingerprint,
    platform: knownServerPlatform(ctx.runtime, server),
    access:
      getPairedServerAccess(
        ctx.runtime.parts.orchestration.getOrchestrationDb(),
        server.peerFingerprint
      )?.state ?? null,
    supported: support === undefined ? null : support !== null
  }
}

export const PAIRED_SERVER_ASKS_METHODS = [
  defineMethod({
    name: 'pairedServerAsks.list',
    permission: 'workspace',
    share: 'not-shared',
    // A paired server's prompt waits on this computer for its person, as on its phone.
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: PairedServerAskListParams,
    handler: async (params, ctx) => {
      // One prompt per server, on the agent its oldest waiting ask names; read from the row alone,
      // so an ask that can't be read never hides its server's prompt.
      const db = ctx.runtime.parts.orchestration.getOrchestrationDb()
      const rows = listPairedServerPrompts(db).filter(
        (row) => params.botId === undefined || row.bot_id === params.botId
      )
      const waiting = new Map<string, string[]>()
      for (const row of listPairedServerAsks(db, { state: 'card' })) {
        waiting.set(row.server_key, [...(waiting.get(row.server_key) ?? []), row.message_id])
      }
      const names = await serverNames(
        ctx,
        rows.map((row) => row.environment_id)
      )
      const botOf = new Map(ctx.runtime.parts.bots.records.list().map((bot) => [bot.id, bot]))
      return {
        cards: rows.map((row) => {
          const serverName = names.get(row.environment_id) ?? null
          return {
            kind: 'server_access' as const,
            messageId: row.message_id,
            waitingMessageIds: waiting.get(row.server_key) ?? [row.message_id],
            environmentId: row.environment_id,
            serverName,
            botId: row.bot_id,
            botName: botOf.get(row.bot_id)?.name ?? null,
            botChatSessionId: botOf.get(row.bot_id)?.chatSessionId ?? null,
            // No text the server wrote: the prompt is about the server, not one message.
            rootSession: '',
            from: { label: serverName ?? 'Paired server', sender: null },
            subject: '',
            body: '',
            createdAt: row.created_at
          }
        })
      }
    }
  }),
  defineMethod({
    name: 'pairedServerAsks.decide',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: PairedServerAskDecideParams,
    handler: async (params, ctx) => {
      requirePerson(ctx, 'answer a message from an agent on a paired server')
      return {
        decided: await decidePairedServerAsk(ctx.runtime, params.messageId, params.decision)
      }
    }
  }),
  defineMethod({
    name: 'pairedServerAsks.servers',
    permission: 'workspace',
    share: 'not-shared',
    // Released phones' per-agent server lists get method_not_found and hide; each server's switch is in Settings › Bots.
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: PairedServerServersParams,
    handler: async (_params, ctx) => {
      const paired = await ctx.runtime.parts.orchestration
        .listOrchestrationWorkerServers()
        .catch(() => [])
      return { servers: await Promise.all(paired.map((entry) => pairedServerItem(ctx, entry))) }
    }
  }),
  defineMethod({
    name: 'pairedServerAsks.setServerAccess',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: PairedServerSetAccessParams,
    handler: async (params, ctx) => {
      requirePerson(ctx, "change whether a paired server's agents may message agents here")
      const server = await ctx.runtime.parts.orchestration
        .resolveOrchestrationWorkerServer(params.environmentId)
        .catch(() => null)
      const applied =
        server &&
        (await setPairedServerAgentAccess(
          ctx.runtime,
          { serverKey: server.peerFingerprint, environmentId: params.environmentId },
          params.allowed
        ))
      if (!applied) {
        throw new OrchestrationError(
          'remote_runtime_unavailable',
          'That server is no longer paired with this computer. Nothing was changed.',
          { effectsApplied: false }
        )
      }
      return { allowed: params.allowed }
    }
  })
]
