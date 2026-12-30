import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { defaultAgentChatLabel } from '#shared/agent-session/conversation-naming/agent-session-chat-label'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { isBotBackgroundRun } from '../../../../../bots/automations/bot-background-run-records'
import { callerTabPerson } from '../../../../../bots/team-share/teammate-rules'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { StructuredAgentSessionReveal } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { isPersonRpcCaller } from '../../../callers/rpc-caller-identity'
import type { RpcContext } from '../../../core'

function isTablessBotBackgroundRun(
  runtime: RpcContext['runtime'],
  host: Pick<StructuredAgentSessionHost, 'tabs'>,
  record: AgentSessionConversationView
): boolean {
  const lookAround = runtime.parts.bots?.lookAround
  if (!lookAround || !isBotBackgroundRun(lookAround, record)) {
    return false
  }
  if (
    host.tabs.getSessionTabId(record.sessionId) !== null ||
    host.tabs.isSessionTabVisible?.(record.sessionId) === true
  ) {
    return false
  }
  return (
    runtime.parts.chats.hasPublishedStructuredAgentSessionTab?.(
      record.location.workspaceId,
      record.sessionId
    ) !== true
  )
}

/** Return a tabless preview reply when the owner previews a tabless bot background run on mobile. */
export async function tryRevealTablessBackgroundPreview(input: {
  ctx: RpcContext
  host: StructuredAgentSessionHost
  requestedSessionId: string
  backgroundPreview?: true
  person: ReturnType<typeof callerTabPerson>
  record: AgentSessionConversationView
  revealed: StructuredAgentSessionReveal
  check: () => void
}): Promise<Extract<RpcResultByMethod['agentSession.reveal'], { ok: true }> | null> {
  const { ctx, host, requestedSessionId, backgroundPreview, person, record, revealed, check } =
    input
  if (
    !backgroundPreview ||
    person !== 'owner' ||
    !ctx.runtime.parts.bots?.lookAround ||
    !isBotBackgroundRun(ctx.runtime.parts.bots.lookAround, record)
  ) {
    return null
  }
  await ctx.runtime.parts.chats.prepareStructuredAgentSessionStartupRestoration?.()
  check()
  if (!isTablessBotBackgroundRun(ctx.runtime, host, record)) {
    return null
  }
  for (const id of new Set([requestedSessionId, revealed.sessionId])) {
    ctx.runtime.parts.bots.markBotThreadSeen?.(id, ctx.callerScope)
  }
  const { sessionId, workspaceId, agent, readable } = revealed
  return {
    ok: true,
    sessionId,
    workspaceId,
    agent,
    readable,
    tabless: true,
    title: record.conversationName ?? defaultAgentChatLabel(agent)
  }
}

/** Promote a tabless background run (Look around / Tidy-up) into a normal tab once a person engages in it. */
export async function promoteTablessBackgroundRunTab(
  context: RpcContext,
  host: StructuredAgentSessionHost,
  sessionId: string
): Promise<void> {
  if (!isPersonRpcCaller(context) || context.orchestrationCaller !== undefined) {
    return
  }
  const record = host.deps.store.getConversation(sessionId)
  if (!record || !isTablessBotBackgroundRun(context.runtime, host, record)) {
    return
  }
  try {
    const person = callerTabPerson(context.callerScope)
    let personList: string | undefined
    await context.runtime.parts.chats.publishStructuredAgentSessionTab({
      person,
      workspaceId: record.location.workspaceId,
      sessionId: record.sessionId,
      agent: record.provider,
      capture: (surface) => {
        personList = surface.personList
      },
      activate: false
    })
    if (context.caller?.kind === 'paired-device') {
      await context.runtime.parts.tabEdits?.clientTabNavigation?.selectCreated(
        personList ?? record.location.workspaceId,
        { sessionId: record.sessionId },
        context.caller.deviceId
      )
    }
  } catch (error) {
    host.deps.logger.warn('promoting background run chat tab failed', {
      scope: 'background-run-tab-promote',
      sessionId,
      error
    })
  }
}
