// One row per worker group and handed-over agent, keyed by bot and origin chat.
import { chatPaneKeySessionId } from '../../shared/agent-session/view/chat-pane-address'
import { isRecord } from '../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import type {
  BotTreeChoice,
  BotTreeProblem,
  BotTreeWorker,
  BotTreeWorkerGroup,
  BotTreeWorkerState
} from '../../shared/bots/bot-tree'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../shared/agent-session/identity/orca-session-address-prefix'
import { toRuntimeExecutionHostId } from '../../shared/execution-host/execution-host'
import {
  sessionWorkerAgentState,
  sessionWorkerIsRunning,
  sessionWorkerRestsOnAsk,
  type OrchestrationSessionWorker
} from '../../shared/orchestration-session-workers'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { choice, sessionChoice, type BotFacts, type BotTreeDispatch } from './bot-tree-facts'
import { botTreeWorkerName } from './bot-tree-names'
import { observedCwd, readBotTreeWorkspaces } from './bot-tree-workspaces'

function workerState(
  dispatch: BotTreeDispatch,
  record: OrchestrationSessionWorker | undefined
): BotTreeWorkerState {
  if (!record) {
    if (dispatch.settled) {
      return dispatch.failed ? 'failed' : 'done'
    }
    return dispatch.serverEnvironmentId ? 'running' : 'unknown'
  }
  if (!sessionWorkerIsRunning(record)) {
    return record.state === 'completed' ? 'done' : record.state === 'failed' ? 'failed' : 'stopped'
  }
  if (sessionWorkerRestsOnAsk(record)) {
    return 'asking-bot'
  }
  if (record.state === 'unverifiable') {
    return 'unreachable'
  }
  const agent = sessionWorkerAgentState(record)
  return agent === 'blocked' || agent === 'waiting' ? 'needs-you' : 'running'
}

function launchChoice(runtime: OrcaRuntimeService, dispatchId: string): Partial<BotTreeChoice> {
  const stored = runtime.getOrchestrationDb().getWorkerDispatch(dispatchId)?.start_options
  try {
    const options: unknown = stored ? JSON.parse(stored) : null
    const launch = isRecord(options) && isRecord(options.launch) ? options.launch.effective : null
    if (!isRecord(launch)) {
      return {}
    }
    const text = (value: unknown) => (typeof value === 'string' ? value : null)
    return { agent: text(launch.agent), model: text(launch.model), effort: text(launch.effort) }
  } catch {
    return {}
  }
}

/** Rows for `shown`; `groups` (hidden ones too) names who started a nested worker. */
export async function readBotTreeWorkers(
  runtime: OrcaRuntimeService,
  facts: readonly BotFacts[],
  groups: readonly BotTreeWorkerGroup<BotTreeDispatch>[],
  shownGroups: readonly BotTreeWorkerGroup<BotTreeDispatch>[],
  active: boolean
): Promise<Map<string, BotTreeWorker[]>> {
  const byBot = new Map(facts.map((entry) => [entry.bot.id, entry]))
  const latestIds = shownGroups.map((group) => group.dispatches.at(-1)!)
  const { readDispatchWorkers } =
    await import('../runtime/rpc/methods/orchestration/worker/session-workers-method')
  const records = new Map(
    (
      await readDispatchWorkers(
        runtime,
        latestIds.filter((entry) => !entry.serverEnvironmentId).map((entry) => entry.id),
        { lostTerminalsEnded: true }
      )
    ).map((record) => [record.dispatchId, record])
  )
  const workspaces = await readBotTreeWorkspaces(
    runtime,
    new Set([
      ...shownGroups.flatMap((group) => {
        const latest = group.dispatches.at(-1)!
        const id = records.get(latest.id)?.worktreeId ?? latest.worktreeId
        return id && !latest.serverEnvironmentId ? [id] : []
      }),
      ...facts.flatMap((entry) =>
        entry.handed.flatMap(({ row }) => (row.worktreeId && !row.hostId ? [row.worktreeId] : []))
      )
    ])
  )

  const workersByChat = new Map<string, BotTreeWorker[]>()
  const push = (botId: string, chatId: string, worker: BotTreeWorker) => {
    const key = `${botId}\0${chatId}`
    workersByChat.set(key, [...(workersByChat.get(key) ?? []), worker])
  }
  // Who a nested worker's creator is, by the session or pane it runs in.
  const workerIdByKey = new Map<string, string>()
  for (const group of groups) {
    for (const dispatch of group.dispatches) {
      for (const key of [dispatch.sessionId, dispatch.paneKey]) {
        if (key) {
          workerIdByKey.set(key, group.workerId)
        }
      }
    }
  }

  for (const group of shownGroups) {
    const first = group.dispatches[0]!
    const latest = group.dispatches.at(-1)!
    const record = records.get(latest.id)
    const state = workerState(latest, record)
    const environment = latest.serverEnvironmentId ?? record?.hostEnvironmentId ?? null
    const worktreeId = record?.worktreeId ?? latest.worktreeId
    const workspace =
      worktreeId && !latest.serverEnvironmentId ? workspaces.get(worktreeId) : undefined
    const sessionId = latest.sessionId ?? record?.chatSessionId ?? null
    const launch = latest.serverEnvironmentId ? {} : launchChoice(runtime, latest.id)
    const session = sessionChoice(sessionId)
    const startedBy =
      workerIdByKey.get(first.creatorSessionId ?? '') ??
      workerIdByKey.get(first.creatorPaneKey ?? '')
    const chat = first.chatId === null ? undefined : byBot.get(first.botId)?.chats.get(first.chatId)
    const problems: BotTreeProblem[] = [
      ...(first.chatId === null ? (['origin-unknown'] as const) : []),
      ...(first.chatId !== null && !chat ? (['origin-chat-missing'] as const) : []),
      ...(!record && !latest.serverEnvironmentId ? (['worker-record-missing'] as const) : []),
      ...(workspace?.missing ? (['workspace-not-found'] as const) : [])
    ]
    push(first.botId, first.chatId ?? 'unknown', {
      workerId: group.workerId,
      sessionId,
      paneKey: record?.paneKey ?? latest.paneKey,
      dispatchId: latest.id,
      dispatchIds: group.dispatches.map((entry) => entry.id),
      runId: record?.runId ?? null,
      taskId: record?.taskId ?? latest.taskId,
      workerName: environment
        ? null
        : botTreeWorkerName(runtime, {
            sessionId,
            paneKey: record?.paneKey ?? latest.paneKey,
            worktreeId: worktreeId ?? null
          }),
      title: record?.title ?? latest.title ?? '',
      state,
      ...(record?.progressNote ? { progressNote: record.progressNote } : {}),
      ...(latest.note ? { note: latest.note } : {}),
      ...(startedBy && startedBy !== group.workerId ? { startedByWorkerId: startedBy } : {}),
      ...choice(
        launch.agent ?? record?.agent ?? latest.agent ?? session.agent,
        launch.model ?? session.model,
        launch.effort ?? session.effort
      ),
      startedAt: record?.startedAt ?? first.createdAt,
      settledAt: record?.settledAt ?? latest.settledAt,
      hostId: environment
        ? toRuntimeExecutionHostId(environment)
        : (workspace?.hostId ?? (record?.host === 'local' ? 'local' : null)),
      worktreeId: worktreeId ?? null,
      workspacePath: workspace?.path ?? null,
      branch: workspace?.branch ?? null,
      observedCwd: await observedCwd(
        runtime,
        !environment && record && sessionWorkerIsRunning(record) ? record.address : null
      ),
      prs: workspace?.linkedPR ? [{ number: workspace.linkedPR, url: null, state: null }] : [],
      itemIds: [],
      problems
    })
  }

  for (const entry of facts) {
    for (const { chatId, row } of entry.handed) {
      if (active && row.state === 'done') {
        continue
      }
      const workspace = row.worktreeId ? workspaces.get(row.worktreeId) : undefined
      const handle = row.paneKey ? runtime.getTerminalHandleForPaneKey(row.paneKey) : null
      // A native chat's pane key names its session; a paired server's names one on that host.
      const chatSession = !row.hostId && row.paneKey ? chatPaneKeySessionId(row.paneKey) : null
      const sessionId = chatSession ? entry.rootOf(chatSession) : null
      const session = sessionChoice(sessionId)
      push(entry.bot.id, chatId, {
        workerId: sessionId
          ? `${ORCA_SESSION_ADDRESS_PREFIX}${sessionId}`
          : (row.paneKey ?? row.key),
        sessionId,
        paneKey: row.paneKey ?? null,
        dispatchId: null,
        dispatchIds: [],
        runId: null,
        taskId: null,
        workerName: row.hostId
          ? null
          : botTreeWorkerName(runtime, {
              sessionId,
              paneKey: row.paneKey ?? null,
              worktreeId: row.worktreeId ?? null
            }),
        title: row.title,
        state: row.state,
        ...(row.note ? { note: row.note } : {}),
        ...choice(row.agent ?? session.agent, session.model, session.effort),
        startedAt: row.startedAt,
        settledAt: row.settledAt ?? null,
        hostId: row.hostId ?? workspace?.hostId ?? null,
        worktreeId: row.worktreeId ?? null,
        workspacePath: workspace?.path ?? null,
        branch: workspace?.branch ?? null,
        observedCwd: await observedCwd(runtime, row.hostId ? null : handle),
        prs: workspace?.linkedPR ? [{ number: workspace.linkedPR, url: null, state: null }] : [],
        itemIds: [],
        problems: workspace?.missing ? ['workspace-not-found'] : []
      })
    }
  }

  return workersByChat
}
