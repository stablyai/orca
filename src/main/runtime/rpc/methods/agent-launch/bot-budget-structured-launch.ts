import { botOfHomeWorkspace } from '../../../../../shared/bots/bot-homes'
import {
  createStructuredAgentSessionForWorktree,
  prepareStructuredAgentSessionCreateForWorktree,
  commitStructuredAgentSessionCreate
} from '../structured-sessions/creation/structured-agent-session-create'
import { resolveUncommittedStructuredCreate } from '../structured-sessions/creation/structured-agent-session-precommit-refusal'
import { assertAgentPromptRequestActive } from '../../../terminal/input/agent-prompt-signals'
import {
  isAgentSessionRefusalError,
  type AgentSessionWireRefusal
} from '../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { isDefinitiveAgentSessionCreateRefusal } from '../../../../../shared/agent-session/failures/agent-session-definitive-refusal'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  requireBotBudgetLaunchAdmission,
  recordBotBudgetUnsupportedWork
} from '../../../bot-budget-launch-admission'
import type { HostLaunchContext } from './agent-launch-host-context'

type CreateArgs = Parameters<typeof createStructuredAgentSessionForWorktree>[0]
type CreateResult = Awaited<ReturnType<typeof createStructuredAgentSessionForWorktree>>

export async function createBudgetedStructuredSession(
  args: CreateArgs,
  context: HostLaunchContext,
  worktreeId: string,
  initialBotIds: readonly string[]
): Promise<CreateResult> {
  if (initialBotIds.length === 0) {
    return createStructuredAgentSessionForWorktree(args)
  }
  const home = botOfHomeWorkspace(context.runtime.bots.list(), worktreeId)
  if (home && initialBotIds.every((botId) => botId === home.id)) {
    return createStructuredAgentSessionForWorktree({
      ...args,
      beforeFirstMessage: async () => {
        await args.beforeFirstMessage?.()
        await requireBotBudgetLaunchAdmission(
          context.runtime,
          { caller: context.orchestrationCaller, workspaceIds: [worktreeId] },
          'structured'
        )
      }
    })
  }
  const sessionId = args.envelope.sessionId
  const sourceId = `structured-session:${sessionId}`
  const newRows = new Set<string>()
  const mark = async (): Promise<void> => {
    const observedAt = Date.now()
    const current = await requireBotBudgetLaunchAdmission(context.runtime, {
      caller: context.orchestrationCaller,
      workspaceIds: [worktreeId]
    })
    const owners = [...new Set([...initialBotIds, ...current])]
    const store = await context.runtime.openAgentSessionRecordStore()
    for (const botId of owners) {
      const inserted = await store.botBudgets.markUnavailable({
        botId,
        sourceId,
        now: observedAt,
        active: true
      })
      if (inserted) {
        newRows.add(botId)
      }
    }
  }
  const settleRefused = async (refusal?: AgentSessionWireRefusal): Promise<void> => {
    const host = getStructuredAgentSessionHost()
    const openingBudgetRefusal =
      args.firstMessage !== undefined &&
      refusal?.code === 'agent_session_operation_invalid' &&
      (refusal.details?.reason === 'botBudgetExhausted' ||
        refusal.details?.reason === 'botBudgetAccountingUnavailable')
    if (
      !host ||
      !newRows.size ||
      refusal?.code === 'agent_session_operation_unknown' ||
      (refusal !== undefined &&
        !refusal.createAttemptRefusedBeforeCommit &&
        !isDefinitiveAgentSessionCreateRefusal(refusal.code) &&
        !openingBudgetRefusal) ||
      host.deps.store.getConversation(sessionId)
    ) {
      return
    }
    const store = await context.runtime.openAgentSessionRecordStore()
    for (const botId of newRows) {
      await store.botBudgets.markUnavailable({
        botId,
        sourceId,
        now: Date.now(),
        active: false,
        neverStarted: true
      })
    }
  }
  let result: CreateResult
  try {
    if (args.firstMessage) {
      result = await createStructuredAgentSessionForWorktree({
        ...args,
        beforeFirstMessage: async () => {
          await args.beforeFirstMessage?.()
          await mark()
        }
      })
    } else if (args.atRest) {
      result = await createStructuredAgentSessionForWorktree(args)
      if (result.ok && !result.replayed) {
        const neverStarted =
          getStructuredAgentSessionHost()?.deps.store.getConversation(sessionId)?.neverStarted ===
          true
        await recordBotBudgetUnsupportedWork(
          context.runtime,
          initialBotIds,
          sourceId,
          !neverStarted
        )
      }
    } else {
      const prepared = await resolveUncommittedStructuredCreate(
        () => prepareStructuredAgentSessionCreateForWorktree(args),
        args.agent
      )
      if ('refusal' in prepared) {
        return { ok: false, refusal: prepared.refusal }
      }
      assertAgentPromptRequestActive(args.signal)
      if (!prepared.host.deps.store.getConversation(sessionId)) {
        await mark()
      }
      result = await commitStructuredAgentSessionCreate({ ...args, prepared, person: args.person })
    }
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error.code === 'operation_unknown' || error.code === 'agent_session_operation_unknown')
    ) {
      throw error
    }
    await settleRefused(isAgentSessionRefusalError(error) ? error.refusal : undefined)
    throw error
  }
  if (!result.ok) {
    await settleRefused(result.refusal)
  }
  return result
}
