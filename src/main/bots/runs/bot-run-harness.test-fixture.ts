import { rmSync } from 'node:fs'
import type { AgentMessageSource } from '#shared/agent-session/journal/agent-session-message-source'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentChildWorkEvidence } from '#shared/agent-status/child-work/agent-status-child-work-evidence'
import { ClaudeChildWorkDecoder } from '../../claude/child-work/claude-child-work-decoder'
import { drainClaudeChildWork } from '../../claude/child-work/claude-child-work-evidence'
import { restateKeptClaudeBackgroundTasks } from '../../claude/relay/claude-kept-background-tasks'
import {
  keptClaudeBackgroundTasks,
  keptClaudeSubagentLaunches,
  keptClaudeTurn
} from '../../claude/relay/claude-kept-turn'
import { claudePromptUuidForSubmission } from '../../claude/structured/lifecycle/claude-structured-session-id'
import { restartedClaudeReplay } from '../../claude/structured/turns/claude-replay-turn-resolution.test-fixture'
import { claudeTurnLifecycleIdentity } from '../../claude/structured/turns/claude-turn-lifecycle-item'
import { watchBotTurnEnds, type BotTurnEnd } from './bot-run-turn-watch'
import {
  assistantText,
  bgToolUse,
  CLAUDE_SESSION,
  NOW,
  openRunJournal,
  runStatusFeed,
  successResult,
  taskStarted
} from './bot-run-background-work.test-fixture'
import { openRunTranslator } from './bot-run-claude-translator.test-fixture'

const cleanups: (() => void)[] = []
export function closeRunHarnesses() {
  while (cleanups.length > 0) {
    cleanups.pop()?.()
  }
}

/** Drives real ClaudeChildWorkDecoder + real AgentHookServer + real StatusFeed signal + real SQLite journal + watchBotTurnEnds. */
export function createRunHarness(provider: 'claude' | 'codex' | 'acp' = 'claude') {
  let clock = NOW
  let clockStopped = false
  const tick = () => (clockStopped ? clock : clock++)
  const sessionId = 'chat-example-1'
  const journal = openRunJournal(sessionId, provider, tick)
  const { dir, db, reads, cursor, admitPrompt, acceptPrompt, writeItem } = journal
  const { queuePrompt, handOverPrompt, settleLate } = journal
  let childWork = new ClaudeChildWorkDecoder()
  const statusFeed = runStatusFeed({
    sessionId,
    provider,
    journal: {
      reads,
      cursor,
      appendItem: async (...row: Parameters<typeof writeItem>) => writeItem(...row)
    },
    now: () => clock,
    turnScope: () => translator.currentTurnScope()
  })
  let operationReads = 0
  let emitCompletion: (event: {
    type: string
    completion?: { sessionId: string }
  }) => void = () => {}
  let emitSub: (event: Record<string, unknown>) => void = () => {}

  let translator = openRunTranslator(journal, sessionId)
  // Sends from before a restart, which only Claude's frames can place.
  let replay: ReturnType<typeof restartedClaudeReplay> | undefined

  cleanups.push(() => {
    translator.dispose()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  const admitEvidence = (edges: AgentChildWorkEvidence[]) => {
    const answers = translator.taskAnswers.takeChange(edges)
    const publishAnswers = answers && statusFeed.stageAnswers(sessionId, answers)
    if (edges.length > 0) {
      statusFeed.publishChildWork(sessionId, edges)
    }
    publishAnswers?.(undefined, () => {})
  }

  const drainChildWork = (at: number) => {
    admitEvidence(
      drainClaudeChildWork(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the drain only asks prompts whether a card awaits an answer
        { childWork, translator, prompts: { awaitsAnswer: () => false } as never },
        null,
        at
      )
    )
  }

  /** Deliver one Claude SDK frame in host order: childWork.observe -> translator.handle -> drainChildWork. */
  const frame = (
    message: Record<string, unknown>,
    opts?: { startsTurn?: boolean; clientMessageId?: string }
  ) => {
    const at = tick()
    const withSession = { session_id: CLAUDE_SESSION, ...message }
    const { opens, settled } = replay?.(withSession) ?? { opens: null, settled: [] }
    childWork.observe(withSession, translator.childToolOwner)
    translator.handle({
      type: 'message',
      sessionId,
      message: withSession,
      observedAt: at,
      ...(opts?.startsTurn ? { startsTurn: true } : {}),
      ...(opts?.clientMessageId ? { clientMessageId: opts.clientMessageId } : {}),
      ...opens
    })
    drainChildWork(at)
    settled.forEach(settleLate)
  }

  const openUserTurn = (
    clientMessageId = 'run-msg-1',
    prompt = 'Run weekly check',
    providerUuid = 'u-turn-1'
  ) => {
    const send = admitPrompt(clientMessageId, prompt, providerUuid)
    frame(
      {
        type: 'user',
        uuid: providerUuid,
        parent_tool_use_id: null,
        message: { role: 'user', content: [{ type: 'text', text: prompt }] }
      },
      { startsTurn: true, clientMessageId }
    )
    return send
  }

  const notifyTurnEnd = () => emitCompletion({ type: 'completion', completion: { sessionId } })

  const host = {
    subscribeTurnCompletions: (listener: { emit: typeof emitCompletion }) => {
      emitCompletion = listener.emit
      return () => {}
    },
    subscribe: async (listener: { emit: typeof emitSub }) => {
      emitSub = listener.emit
      return () => {}
    },
    currentWork: async () => null,
    reads: {
      readBackgroundWork: (id: string) => statusFeed.backgroundWork.read(id),
      subscribeBackgroundWork: (
        fn: Parameters<typeof statusFeed.backgroundWork.subscribe>[0],
        id?: string
      ) => statusFeed.backgroundWork.subscribe(fn, id)
    },
    journalReads: async () => ({
      ...reads,
      operationWindow: async (anchors: Parameters<typeof reads.operationWindow>[0]) => {
        operationReads += 1
        return reads.operationWindow(anchors)
      }
    })
  }

  return {
    host,
    sessionId,
    get childWork() {
      return childWork
    },
    statusFeed,
    admitEvidence,
    emitUiBackgroundBatch: () =>
      emitSub({
        type: 'batch',
        batch: { items: [], submissions: [], removedItemIds: [] },
        backgroundTasks: {
          state: 'monitoring',
          children: statusFeed.readChildWork(sessionId) ?? []
        }
      }),
    frame,
    openRunPrompt: openUserTurn,
    openUserTurn,
    notifyTurnEnd,
    setClockBack: () => (clock -= 60_000),
    stopClock: (stopped: boolean) => (clockStopped = stopped),
    promptUuid: (id: string) =>
      claudePromptUuidForSubmission(sessionId, agentJournalSubmissionKey(id)),
    backgroundCount: () => statusFeed.backgroundWork.read(sessionId).count,
    readsCount: () => operationReads,
    launchSubagentTurn: (id: string, turn1Text: string) => {
      frame(bgToolUse(`a-${id}-1`, `toolu_${id}`, 'Agent', { prompt: id, run_in_background: true }))
      frame(taskStarted(`agent_${id}`, `toolu_${id}`, 'local_agent'))
      frame(assistantText(`a-${id}-2`, turn1Text))
      frame(successResult(`r-${id}-1`))
    },
    launchCommand: (id: string) => {
      frame(bgToolUse(`a-${id}-1`, `toolu_${id}`, 'Bash', { command: id, run_in_background: true }))
      frame(taskStarted(`bash_${id}`, `toolu_${id}`, 'local_bash'))
    },
    /** Orca restarts while the agent keeps running: only the journal survives. */
    restartOrca: async (openTaskIds: string[]) => {
      await statusFeed.drainChildWork(sessionId)
      statusFeed.forget(sessionId)
      statusFeed.stageAnswers(sessionId, {})?.(undefined, () => {})
      translator.dispose()
      translator = openRunTranslator(journal, sessionId)
      const { items } = await reads.generation()
      const subagentLaunches = keptClaudeSubagentLaunches(items)
      const kept = keptClaudeTurn(items, CLAUDE_SESSION)
      translator.adoptKept({
        turn: kept?.kind === 'turn' ? kept.turn : null,
        tools: [],
        backgroundTasks: keptClaudeBackgroundTasks(items),
        subagentLaunches
      })
      const { unansweredSends } = await reads.claudeSnapshot()
      replay = restartedClaudeReplay({
        sessionId,
        providerSessionId: CLAUDE_SESSION,
        translator,
        unansweredSends
      })
      childWork = new ClaudeChildWorkDecoder(translator.taskInvocations)
      restateKeptClaudeBackgroundTasks(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: restateKeptClaudeBackgroundTasks only calls backgroundTasks.restate here
        { childWork, translator, backgroundTasks: { restate: () => {} } as never },
        openTaskIds,
        false,
        subagentLaunches
      )
      drainChildWork(tick())
    },
    setAgentExited: () => {
      childWork.clear()
      drainChildWork(tick())
    },
    /** The agent process died, so the host ends the turn it was running. */
    interruptTurn: async (turnUuid: string) => {
      childWork.clear()
      drainChildWork(tick())
      for (const { body } of (await reads.generation()).items) {
        if (body.kind === 'turn' && body.state === 'running') {
          const cut = { ...body, state: 'interrupted' as const, completedAt: tick() }
          writeItem(claudeTurnLifecycleIdentity(CLAUDE_SESSION, turnUuid), cut)
        }
      }
    },
    steerIntoTurn: (
      turnUuid: string,
      clientMessageId: string,
      text: string,
      from?: AgentMessageSource
    ) => {
      const turn = claudeTurnLifecycleIdentity(CLAUDE_SESSION, turnUuid)
      const uuid = `u-${clientMessageId}`
      admitPrompt(clientMessageId, text, uuid, { turn, via: 'steer' }, undefined, from)
      notifyTurnEnd()
    },
    queuePrompt,
    handOverPrompt,
    readIntoTurn: (turnUuid: string, clientMessageId: string) => {
      const turn = claudeTurnLifecycleIdentity(CLAUDE_SESSION, turnUuid)
      acceptPrompt(clientMessageId, `u-${clientMessageId}`, { turn, via: 'steer' })
      notifyTurnEnd()
    }
  }
}

/** Watches a run without awaiting it; `ended` stays undefined while the run waits. */
export function watchRun(
  h: ReturnType<typeof createRunHarness>,
  send: Parameters<ReturnType<typeof watchBotTurnEnds>['next']>[0],
  options?: Parameters<typeof watchBotTurnEnds>[1]
) {
  const run: { ended?: BotTurnEnd } = {}
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the watch surface over real SQLite journal reads
  const watch = watchBotTurnEnds(h.host as never, { waitForBackgroundWork: true, ...options })
  void watch.next(send).then((ended) => (run.ended = ended))
  return run
}
