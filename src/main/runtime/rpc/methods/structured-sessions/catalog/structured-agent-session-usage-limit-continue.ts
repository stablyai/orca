import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { botOfHomeWorkspace } from '#shared/bots/workspaces/bot-homes'
import {
  CancelUsageLimitContinueParams,
  ListUsageLimitContinuesParams,
  type UsageLimitContinueEntry
} from '#shared/rpc-contract/structured-agent-session/usage-limit-continue-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { hasOpenOrSavedChats } from '../../../../agent-session/installation/structured-agent-session-host-refusal'
import { createCanonicalOrcaSessionResolver } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { readAgentSessionRecordStore } from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { botNamed } from '../../bots/access/caller-bot'
import { defineMethod } from '../../../core'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'

export const STRUCTURED_AGENT_SESSION_USAGE_LIMIT_CONTINUE_METHODS = [
  defineMethod({
    name: 'agentSession.listUsageLimitContinues',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ListUsageLimitContinuesParams,
    handler: async (
      params,
      ctx
    ): Promise<RpcResultByMethod['agentSession.listUsageLimitContinues']> => {
      const bot = params.bot ? botNamed(ctx.runtime, params.bot) : null
      if (!getStructuredAgentSessionHost() && !(await hasOpenOrSavedChats())) {
        return { continues: [] }
      }
      const host = await requireInstalledStructuredHost(ctx)
      const bots = ctx.runtime.parts.bots.records.list()
      const botScope = bot
        ? (id: string) => {
            const r = host.deps.store.getRecord(id)
            return Boolean(r && botOfHomeWorkspace(bots, r.location.workspaceId)?.id === bot.id)
          }
        : undefined
      const { continues: scheduled, incomplete } =
        await host.usageLimitContinue.listScheduled(botScope)
      const rootOf = createCanonicalOrcaSessionResolver(readAgentSessionRecordStore())
      const continues: UsageLimitContinueEntry[] = scheduled.flatMap((entry) => {
        const record = host.deps.store.getRecord(entry.sessionId)
        if (!record) {
          return []
        }
        const ownerBot = bot ?? botOfHomeWorkspace(bots, record.location.workspaceId)
        const workspace = ownerBot
          ? undefined
          : (ctx.runtime.parts.sessions.getWorkspaceLabel(
              record.location.workspaceId,
              record.location.executionHostId
            )?.workspace ?? record.location.workspaceId)
        return [
          {
            ...entry,
            orcaSessionId: isOrcaSessionId(entry.sessionId)
              ? rootOf(entry.sessionId)
              : entry.sessionId,
            agent: record.provider,
            title: record.conversationName ?? null,
            ...(ownerBot ? { bot: ownerBot.name } : {}),
            ...(workspace ? { workspace } : {})
          }
        ]
      })
      return incomplete ? { continues, incomplete: true } : { continues }
    }
  }),
  defineMethod({
    name: 'agentSession.cancelUsageLimitContinue',
    permission: 'workspace',
    share: 'not-shared',
    // "Don't continue" on a usage-limit row the host manages at its reset.
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: CancelUsageLimitContinueParams,
    handler: async (
      params,
      ctx
    ): Promise<RpcResultByMethod['agentSession.cancelUsageLimitContinue']> => {
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      const outcome = await host.usageLimitContinue.cancel(params)
      return { ok: true as const, outcome }
    }
  }),
  defineMethod({
    name: 'agentSession.resumeUsageLimitContinue',
    permission: 'workspace',
    share: 'not-shared',
    // "Auto-continue on reset" on that same row.
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: CancelUsageLimitContinueParams,
    handler: async (
      params,
      ctx
    ): Promise<RpcResultByMethod['agentSession.resumeUsageLimitContinue']> => {
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      await host.usageLimitContinue.resume(params)
      return { ok: true as const }
    }
  })
]
