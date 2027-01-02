import { withStructuredHistoryInvocation } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-invocation'
import { claudePermissionPickedWhileStarting } from '../permissions/claude-permission-picks'
import { usableJournalHistoryOrigin } from '../../../native-chat/agent-session-journal/context-epochs/journal-history-origin'
import type {
  StructuredAgentSessionProviderOpenInput,
  StructuredAgentSessionProviderOpenResult
} from '../../../native-chat/agent-session-wire/startup/structured-agent-session-provider-open-contract'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { readClaudeStructuredSessionSettings } from '../launch/claude-structured-session-acquisition-options'
import { openClaudeSession, readClaudeStartupFacts } from './claude-structured-session-startup'
import {
  holdKeptClaudeSends,
  seedRetiredClaudeDispatchWaiters
} from '../dispatch/claude-structured-dispatch-waiters'
import { catchUpClaudeTranscript } from '../../transcripts/claude-transcript-catch-up'
import { adoptClaudeImportedResumePoint } from '../turns/claude-structured-resume-point'
import { readyClaudePromptSuggestionPause } from '../claude-prompt-suggestion-pause'
import { keptClaudeAgentRelay } from '../../relay/claude-kept-agent-connection'
import {
  adoptClaudeStartupSchedules,
  reportClaudeSchedulesRead
} from '../../child-work/claude-saved-schedules'
import { applyKeptClaudeModeOwed, noteKeptClaudeReattach } from '../../relay/claude-kept-permission'
import { restateKeptClaudeBackgroundTasks } from '../../relay/claude-kept-background-tasks'
import {
  keptClaudeBackgroundTasks,
  keptClaudeSubagentLaunches,
  keptClaudeToolCalls,
  keptClaudeTurn
} from '../../relay/claude-kept-turn'
import type {
  ClaudeSession,
  ClaudeStructuredSessionAdapterDeps
} from '../claude-structured-session-state'
import type { ClaudeStructuredSessionEvent } from '../lifecycle/claude-structured-session-event'

type ClaudeOpenInput = {
  request: StructuredAgentSessionProviderOpenInput
  session: ClaudeSession
  sessions: Map<string, ClaudeSession>
  deps: ClaudeStructuredSessionAdapterDeps
  emit: (session: ClaudeSession, event: ClaudeStructuredSessionEvent) => void
  /** Whether a reader shows the session's prompt suggestions right now. */
  promptSuggestionsWanted?: (sessionId: string) => boolean
  publishChildWork?: (sessionId: string, session: ClaudeSession) => void
}

export async function openClaudeStructuredSession(
  input: ClaudeOpenInput
): Promise<StructuredAgentSessionProviderOpenResult> {
  const { request, session } = input
  request.signal.throwIfAborted()
  if (
    session.fence !== request.fence ||
    session.acquisitionGeneration !== request.acquisitionGeneration
  ) {
    throw new Error('claude session was replaced before open')
  }
  try {
    return await openStartingClaudeSession(input)
  } catch (error) {
    // The start's first ending cause is its report; a Stop stays Stop, so a later result is still taken.
    throw request.signal.aborted ? error : session.initialization.startup.fail(error)
  }
}

async function openStartingClaudeSession(
  input: ClaudeOpenInput
): Promise<StructuredAgentSessionProviderOpenResult> {
  const { request, session, sessions, deps, emit } = input
  const { proof, account, launchSendsCustomAuthHeader, resumesTranscript, onLateRefusal, startup } =
    session.initialization
  const opened = openClaudeSession({
    session,
    facts:
      session.initialization.facts ??
      readClaudeStartupFacts({
        connection: session.connection,
        initProof: proof,
        sessionId: request.sessionId,
        providerSessionId: session.providerSessionId,
        resumesTranscript,
        account,
        launchSendsCustomAuthHeader,
        requestTimeoutMs: deps.requestTimeoutMs,
        emit: (event) => emit(session, event)
      }),
    readSettings: () =>
      readClaudeStructuredSessionSettings(session.connection, deps.requestTimeoutMs),
    isCurrent: () => sessions.get(request.sessionId) === session,
    diagnose: (diagnostic) =>
      emit(session, { type: 'auth-diagnostic', sessionId: request.sessionId, diagnostic }),
    onLateRefusal,
    report: (event) =>
      emit(session, {
        ...event,
        sessionId: request.sessionId,
        fence: session.fence,
        acquisitionGeneration: session.acquisitionGeneration
      }),
    ...(deps.backgroundCompaction ? { backgroundCompaction: deps.backgroundCompaction } : {}),
    ...(deps.logger ? { logger: deps.logger } : {})
  })
  // A failure Claude reports while initialize or catch-up is pending fails this open at once.
  const result = await waitForPromiseWithSignal(
    startup.race(opened, request.signal),
    request.signal
  )
  const current = () => {
    if (sessions.get(request.sessionId) !== session || request.signal.aborted) {
      throw new Error('claude session closed before startup completed')
    }
  }
  current()
  readyClaudePromptSuggestionPause(
    session,
    input.promptSuggestionsWanted?.(request.sessionId) ?? false
  )
  // The stored leaf is set only on a resume, and is the chat's last completed turn.
  const history = session.initialization.history
  const leafUuid = history.leafUuid
  const events = session.events
  await events?.snapshotCurrent?.()
  current()
  const snapshot = events?.journalSnapshot?.()
  seedRetiredClaudeDispatchWaiters(
    session,
    request.sessionId,
    snapshot?.unansweredSends,
    snapshot?.unansweredSendsTruncated
  )
  const origin = usableJournalHistoryOrigin(
    (await events?.journalHistory?.()?.reads.historyOrigin()) ?? null
  )
  // A kept agent's output since the last ack is replayed in order instead of transcript catch-up.
  const kept = keptClaudeAgentRelay(session.connection)
  if (kept) {
    // The journal holds the kept agent's output through the last ack and the replay brings the
    // rest, so its turn ends may move the resume point (or the next cold resume re-imports them).
    history.covered = true
    const saved = await events?.journalHistory?.()?.reads.generation()
    const items = saved?.items ?? []
    const pending = saved?.submissions.filter((send) => send.dispatchState === 'pending') ?? []
    holdKeptClaudeSends(session, new Set(pending.map((send) => send.clientMessageId)))
    const keptTurn = keptClaudeTurn(items, session.providerSessionId)
    const backgroundTasks = keptClaudeBackgroundTasks(items)
    const subagentLaunches = keptClaudeSubagentLaunches(items)
    session.translator?.adoptKept({
      turn: keptTurn?.kind === 'turn' ? keptTurn.turn : null,
      tools: keptClaudeToolCalls(items),
      backgroundTasks,
      ...(kept.workCarried ? { openTaskIds: new Set(kept.taskIds) } : {}),
      subagentLaunches
    })
    if (keptTurn?.kind === 'command') {
      events?.appendItem(keptTurn.identity, keptTurn.body, { turnScope: { kind: 'thread' } })
    }
    // After a crash nothing told the daemon what was running, so the saved running rows stay live.
    const taskIds = kept.workCarried
      ? kept.taskIds
      : [...new Set([...kept.taskIds, ...backgroundTasks.map((row) => row.block.taskId)])]
    const ended = new Set(kept.endedTaskIds)
    const endedCommands = backgroundTasks.flatMap(({ block }) =>
      block.kind === 'command' && ended.has(block.taskId) ? [block.taskId] : []
    )
    restateKeptClaudeBackgroundTasks(
      session,
      taskIds,
      keptTurn !== null,
      subagentLaunches,
      new Set(endedCommands)
    )
    // Claude's own last word on its mode (Plan included) outranks what its launch reported.
    if (kept.confirmedMode !== undefined) {
      session.reportedOptions.reportedPermissionMode = kept.confirmedMode
    }
    noteKeptClaudeReattach(session)
    // Claude runs another mode than the chat's (a pick made while it last reattached): written now,
    // not with the next message, which a steer would skip. Plan is left by its own exit.
    const confirmed = kept.confirmedMode
    if (
      confirmed != null &&
      confirmed !== 'plan' &&
      confirmed !== session.launchIntent?.permissionMode
    ) {
      void applyKeptClaudeModeOwed(session, undefined).catch(() => {})
    }
    // The cached initialize answer predates the restart; ask once before releasing held output.
    if (session.schedules.unknown && kept.reinitialize) {
      const askTimeoutMs = Math.min(deps.requestTimeoutMs ?? 5_000, 5_000)
      try {
        const answer = await waitForPromiseWithSignal(
          kept.reinitialize(askTimeoutMs),
          request.signal
        )
        current()
        await adoptClaudeStartupSchedules({
          schedules: session.schedules,
          cwd: session.initialization.cwd,
          providerSessionId: session.providerSessionId,
          start: 'kept',
          answer,
          isCurrent: () => sessions.get(request.sessionId) === session && !request.signal.aborted
        })
      } catch (error) {
        if (request.signal.aborted || sessions.get(request.sessionId) !== session) {
          throw error
        }
        reportClaudeSchedulesRead('kept', 'ask_failed')
      }
    }
    input.publishChildWork?.(request.sessionId, session)
  }
  // With no turn end saved (the first turn never finished here), what came after its prompt.
  const fromFirstPrompt = !leafUuid && origin?.kind !== 'native_copy'
  if (!kept && resumesTranscript && events) {
    let windowLeaf: string | undefined
    const catchUp = withStructuredHistoryInvocation(
      session,
      request.signal,
      async (signal, revoke) => {
        const release = session.translator?.subscribeContextActivity(revoke)
        try {
          return await catchUpClaudeTranscript({
            sessionId: request.sessionId,
            providerSessionId: session.providerSessionId,
            leafUuid: leafUuid ?? '',
            fromFirstPrompt,
            claudeConfigDir: session.initialization.claudeConfigDir,
            cwd: session.initialization.cwd,
            sink: events,
            skipEmptyCommit: true,
            newestWindow: (leaf) => {
              windowLeaf = leaf
            },
            externalAuth: () => session.usesExternalAuth === true,
            signal,
            assertCurrent: () => {
              current()
              if (
                session.translator?.contextActivity !== history.contextActivity ||
                session.dispatchSequence !== 0
              ) {
                throw new Error('claude made live progress before catch-up completed')
              }
            },
            ...(deps.logger ? { logger: deps.logger } : {})
          })
        } finally {
          release?.()
        }
      }
    )
    const caughtUp = await waitForPromiseWithSignal(
      startup.race(catchUp, request.signal),
      request.signal
    )
    // A first turn's import is display only: the resume point stays the chat's start.
    history.covered = fromFirstPrompt ? history.covered : caughtUp
    current()
    // Rows a window skipped are never read again, so the next open starts after the window.
    if (caughtUp && windowLeaf && !fromFirstPrompt) {
      adoptClaudeImportedResumePoint(session, windowLeaf)
    }
  }
  startup.open()
  // A pick saved since this agent's launch reaches it at ready; until then nothing but Full access
  // auto-approves, ahead of the waiting requests the release hands on.
  const picked = request.permissionMode?.()
  if (kept && picked != null && picked !== 'full-access') {
    claudePermissionPickedWhileStarting(session, false)
  }
  kept?.releaseOutput()
  // After a resume Claude may switch from the recorded prompt to this launch's on compaction.
  return {
    ...result,
    link: session.link,
    newConversation: !resumesTranscript,
    ...(!kept ? { promptAfterCompaction: 'opening-or-launch' as const } : {})
  }
}
