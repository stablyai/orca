import { agentSessionRefusalError } from '#shared/agent-session/failures/agent-session-wire-refusals'
import { structuredAgentSessionHostTabId } from '#shared/agent-session/view/structured-agent-session-host-tab-id'
import { isRecord } from '#shared/validation/record'
import type { RpcContext } from '../core'

/** Acts of a person that carry no mutation envelope. */
const PLAIN_ACTS = new Set([
  'agentSession.cancelUsageLimitContinue',
  'agentSession.continueInterrupted',
  'agentSession.rename',
  'agentSession.resumeUsageLimitContinue',
  'agentSession.skipAsyncQuestions'
])

function isPlainAct(method: string, params: Record<string, unknown>): boolean {
  if (method === 'agentSession.mcp') {
    return isRecord(params.operation) && params.operation.action !== 'status'
  }
  return PLAIN_ACTS.has(method)
}

/** What a person's act names, or null for a call that is none. */
export function agentSessionActOf(method: string, params: unknown): Record<string, unknown> | null {
  const given = isRecord(params) ? params : {}
  return isRecord(given.envelope) ? given.envelope : isPlainAct(method, given) ? given : null
}

/** Whose background runs open without a tab: the owner's phone, never a teammate's. */
export function isOwnersPhone(ctx: Pick<RpcContext, 'clientKind' | 'callerScope'>): boolean {
  return ctx.clientKind === 'mobile' && ctx.callerScope?.kind !== 'bot-share'
}

/** Before a person's first act in a background run their phone only reads, the run gets its tab,
 *  so the act runs in it as in any chat. Without its tab the act is refused before it runs. */
export async function keepReadRunActedOn(
  ctx: Pick<RpcContext, 'runtime' | 'pairedDeviceId' | 'clientKind' | 'callerScope'>,
  method: string,
  params: unknown
): Promise<void> {
  const { runtime, pairedDeviceId } = ctx
  if (
    !pairedDeviceId ||
    !isOwnersPhone(ctx) ||
    !method.startsWith('agentSession.') ||
    method === 'agentSession.ensure'
  ) {
    return
  }
  const act = agentSessionActOf(method, params) ?? {}
  const rowId = typeof act.sessionId === 'string' && structuredAgentSessionHostTabId(act.sessionId)
  const { chatHost, chats, tabs } = runtime.parts
  if (!rowId || !tabs.readRuns.has(pairedDeviceId, rowId)) {
    return
  }
  // The first act after a restart can come before the chats are loaded.
  await chatHost.ensureStructuredAgentSessionHost()
  // The phone may have closed its row while this waited; the act still needs the run's tab.
  const run = tabs.readRuns.runWithoutTab(rowId)
  if (!run) {
    return
  }
  await chats.publishStructuredAgentSessionTab({
    person: 'owner',
    workspaceId: run.location.workspaceId,
    sessionId: run.sessionId,
    agent: run.provider,
    activate: false
  })
  // A tab that could not be saved is only logged there, and leaves the run as it was.
  if (tabs.readRuns.runWithoutTab(rowId)) {
    throw agentSessionRefusalError('agent_session_operation_invalid', {
      reason: 'journalWriteFailed'
    })
  }
}
