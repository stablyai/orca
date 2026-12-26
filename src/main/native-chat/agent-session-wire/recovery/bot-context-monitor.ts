import type { AgentSessionJournal } from '../../agent-session-journal/store/journal-store'
import type { AgentSessionTurnCompletion } from '#shared/agent-session/view/agent-session-turn-completion-wire'
import { BoundedMap } from '#shared/collections/bounded-map'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import {
  contextPressure,
  judgeBotContext,
  pressureBand,
  readBotContextPolicies
} from './bot-context-policy'

async function idleTurnFacts(
  journal: AgentSessionJournal,
  fence: number,
  turnId: string,
  userItemId: string,
  quiet: boolean
) {
  const { reads } = journal
  const [opener, status, goal, pending, queued, person] = await Promise.all([
    reads.itemBody(userItemId),
    reads.statusState(fence),
    reads.threadGoalSource(),
    reads.pendingSubmissions(),
    journal.queuedMessages.list(),
    reads.latestPersonAcceptedAt()
  ])
  if (
    opener?.kind !== 'message' ||
    opener.role !== 'user' ||
    opener.command ||
    goal.goal ||
    status.latestRequest?.kind !== 'turn' ||
    status.latestRequest.id !== turnId ||
    status.summary.status !== 'idle' ||
    status.summary.openAsyncQuestion ||
    pending.length ||
    queued.length
  ) {
    return null
  }
  return {
    personalInput: person !== null || !!opener.carriedCards?.length,
    // The completion carries the host's Bot-aware verdict. Plain status reads omit quiet markers.
    quiet,
    ...(opener.origin === 'automation-run' && opener.automationRun
      ? { run: opener.automationRun }
      : {}),
    ...(status.summary.lastAssistantMessage ? { reply: status.summary.lastAssistantMessage } : {})
  }
}

export function createBotContextMonitor(
  context: () => StructuredAgentSessionMutationContext,
  send: (
    sessionId: string,
    command: 'compact' | 'clear',
    stillCurrent: () => boolean
  ) => Promise<void>
) {
  const raw = process.env.ORCA_BOT_CONTEXT_POLICIES
  if (!raw) {
    return null
  }
  const key = process.env.TYPESAFE_API_KEY?.trim()
  if (!key) {
    console.warn('[bot-context] No TypeSafe key. Policies disabled.')
    return null
  }
  let policies: ReturnType<typeof readBotContextPolicies>
  try {
    policies = readBotContextPolicies(raw)
  } catch {
    console.warn('[bot-context] Invalid policies. Policies disabled.')
    return null
  }

  const active = new Map<string, AbortController>()
  const bands = new BoundedMap<string, number>({ maxEntries: 512 })
  const cancel = (id: string) => {
    active.get(id)?.abort()
    active.delete(id)
  }

  async function evaluate(
    { sessionId, turnId, quiet }: AgentSessionTurnCompletion,
    controller: AbortController
  ) {
    const ctx = context()
    const { store, ownerHomeBotId } = ctx.deps
    const record = store.getRecord(sessionId)
    const botId = record && ownerHomeBotId?.(record)
    const config = botId && Object.hasOwn(policies, botId) && policies[botId]
    const session = ctx.sessions.get(sessionId)
    const child = session?.child
    if (!config || !record || !session || !child || !ownerHomeBotId || !key) {
      return
    }
    const { journal } = session
    const { reads } = journal
    const cursor = journal.cursor()
    const turn = await reads.newestTurn()
    if (
      turn?.turnId !== turnId ||
      turn.state !== 'completed' ||
      turn.outcome !== 'success' ||
      turn.endInferred ||
      !turn.userItemId
    ) {
      return
    }
    const pressure = contextPressure(turn.contextUsage, config.limitTokens)
    if (controller.signal.aborted || pressure === null) {
      return
    }
    const band = pressureBand(config, pressure)
    if (band === null) {
      bands.delete(sessionId)
      return
    }
    if ((bands.get(sessionId) ?? -1) >= band) {
      return
    }
    const current = () => {
      const position = journal.cursor()
      const now = store.getRecord(sessionId)
      return (
        !controller.signal.aborted &&
        position.epoch === cursor.epoch &&
        position.sequence === cursor.sequence &&
        !!now &&
        now.provider === record.provider &&
        ownerHomeBotId(now) === botId &&
        ctx.sessions.get(sessionId)?.child === child &&
        !session.switchCommand &&
        !store.isSessionExplicitlyClosed(sessionId) &&
        !ctx.childWorkOpen(sessionId) &&
        !ctx.childWorkIncomplete(sessionId) &&
        !ctx.deps.usageLimitAutoContinue?.isWorkspaceAsleep(
          now.location.workspaceId,
          now.location.executionHostId
        )
      )
    }
    const facts = await idleTurnFacts(journal, child.fence, turnId, turn.userItemId, quiet === true)
    if (!facts || !current()) {
      return
    }
    bands.set(sessionId, band)
    const action = await judgeBotContext(
      config,
      {
        ...facts,
        pressure,
        personalInput: facts.personalInput || !!turn.answeredTurnItemIds?.length
      },
      key,
      AbortSignal.any([controller.signal, AbortSignal.timeout(5000)])
    )
    if (!current()) {
      return
    }
    console.info('[bot-context]', {
      botId,
      pressure: Math.round(pressure),
      mode: config.mode,
      recommendation: action
    })
    if (config.mode === 'observe' || action === 'keep') {
      return
    }
    if (action === 'compact' && !ctx.deps.agents.capabilities(record.provider)?.compact) {
      return
    }
    await send(sessionId, action, current)
    bands.delete(sessionId)
  }

  return {
    completed(completion: AgentSessionTurnCompletion) {
      const id = completion.sessionId
      cancel(id)
      const controller = new AbortController()
      active.set(id, controller)
      void evaluate(completion, controller)
        .catch(() => {
          if (!controller.signal.aborted) {
            console.warn('[bot-context] Could not evaluate or apply policy.')
          }
        })
        .finally(() => {
          if (active.get(id) === controller) {
            active.delete(id)
          }
        })
    },
    cancel,
    dispose() {
      for (const id of active.keys()) {
        cancel(id)
      }
      bands.clear()
    }
  }
}
