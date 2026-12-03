import { withStructuredHistoryInvocation } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-invocation'
import { claudePermissionPickedWhileStarting } from '../permissions/claude-permission-picks'
import { usableJournalHistoryOrigin } from '../../../native-chat/agent-session-journal/context-epochs/journal-history-origin'
import type {
  CaptureMailRestartOptions,
  StructuredAgentSessionProviderOpenInput,
  StructuredAgentSessionProviderOpenResult
} from '../../../native-chat/agent-session-wire/startup/structured-agent-session-provider-open-contract'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { readClaudeStructuredSessionSettings } from '../launch/claude-structured-session-acquisition-options'
import {
  readClaudeSettingsApplied,
  readClaudeSettingsEffort,
  readClaudeSettingsFastMode
} from '../launch/claude-structured-session-options'
import {
  claudeTakesFlagSettings,
  setClaudeStructuredOption
} from '../launch/claude-structured-options'
import { claudeExecutionObservations } from '../turns/claude-structured-execution-observations'
import { openClaudeSession, readClaudeStartupFacts } from './claude-structured-session-startup'
import { catchUpClaudeTranscript } from '../../transcripts/claude-transcript-catch-up'
import { readyClaudePromptSuggestionPause } from '../claude-prompt-suggestion-pause'
import { keptClaudeAgentRelay } from '../../relay/claude-kept-agent-connection'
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
  const { proof, account, resumesTranscript, onLateRefusal, startup } = session.initialization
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
      })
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
  const origin = usableJournalHistoryOrigin(
    (await events?.journalHistory?.()?.reads.historyOrigin()) ?? null
  )
  // A kept agent's output since the last ack is replayed in order instead of transcript catch-up.
  const kept = keptClaudeAgentRelay(session.connection)
  if (kept) {
    // The journal holds the kept agent's output through the last ack and the replay brings the
    // rest, so its turn ends may move the resume point (or the next cold resume re-imports them).
    history.covered = true
    const items = (await events?.journalHistory?.()?.reads.generation())?.items ?? []
    const keptTurn = keptClaudeTurn(items, session.providerSessionId)
    const backgroundTasks = keptClaudeBackgroundTasks(items)
    const subagentLaunches = keptClaudeSubagentLaunches(items)
    session.translator?.adoptKept({
      turn: keptTurn?.kind === 'turn' ? keptTurn.turn : null,
      tools: keptClaudeToolCalls(items),
      backgroundTasks,
      subagentLaunches
    })
    if (keptTurn?.kind === 'command') {
      events?.appendItem(keptTurn.identity, keptTurn.body, { turnScope: { kind: 'thread' } })
    }
    // After a crash nothing told the daemon what was running, so the saved running rows stay live.
    const taskIds = kept.workCarried
      ? kept.taskIds
      : [...new Set([...kept.taskIds, ...backgroundTasks.map((row) => row.block.taskId)])]
    restateKeptClaudeBackgroundTasks(session, taskIds, keptTurn !== null, subagentLaunches)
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
    input.publishChildWork?.(request.sessionId, session)
  }
  // With no turn end saved (the first turn never finished here), what came after its prompt.
  const fromFirstPrompt = !leafUuid && origin?.kind !== 'native_copy'
  if (!kept && resumesTranscript && events) {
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
  }
  startup.open()
  // A pick saved since this agent's launch reaches it at ready; until then nothing but Full access
  // auto-approves, ahead of the waiting requests the release hands on.
  const picked = request.permissionMode?.()
  if (kept && picked != null && picked !== 'full-access') {
    claudePermissionPickedWhileStarting(session, false)
  }
  kept?.releaseOutput()
  return {
    ...result,
    link: session.link,
    newConversation: !resumesTranscript,
    ...(kept ? { reusedProcess: true as const } : {})
  }
}

export function captureClaudeMailRestartOptions(
  sessions: ReadonlyMap<string, ClaudeSession>,
  requestTimeoutMs: number | undefined
): CaptureMailRestartOptions {
  const timeoutMs = Math.min(requestTimeoutMs ?? 5_000, 5_000)
  return async ({ sessionId, fence, generation, signal: captureSignal }) => {
    captureSignal?.throwIfAborted()
    const session = sessions.get(sessionId)
    if (session?.fence !== fence || session.acquisitionGeneration !== generation) {
      throw new Error('Claude session changed before reading its settings')
    }
    const sequence = session.optionMutationSequence
    const settings = await waitForPromiseWithSignal(
      session.connection.getSettings({ timeoutMs }),
      captureSignal
    )
    captureSignal?.throwIfAborted()
    if (settings == null) {
      throw new Error('Claude returned no settings to preserve on restart')
    }
    if (
      sessions.get(sessionId) !== session ||
      session.connection.closed ||
      session.optionMutationSequence !== sequence ||
      session.settingsObservation?.pending
    ) {
      throw new Error('Claude session changed while reading its settings')
    }
    const model =
      readClaudeSettingsApplied(settings)?.model ?? claudeExecutionObservations(session).model
    const effort = readClaudeSettingsEffort(settings)
    const fastMode = readClaudeSettingsFastMode(settings)
    const options: Readonly<Record<string, string>> = {
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(fastMode === null ? {} : { fastMode: String(fastMode) })
    }
    return {
      options,
      restore: async ({ fence: nextFence, generation: nextGeneration, isCurrent, signal }) => {
        const next = sessions.get(sessionId)
        if (!next) {
          throw new Error('Claude replacement ended before restoring mail settings')
        }
        const assertCurrent = () => {
          signal.throwIfAborted()
          if (
            next === session ||
            next.fence !== nextFence ||
            next.acquisitionGeneration !== nextGeneration ||
            sessions.get(sessionId) !== next ||
            next.connection.closed ||
            next.dispatchSequence !== 0 ||
            !isCurrent()
          ) {
            throw new Error('Claude replacement changed before restoring mail settings')
          }
        }
        // Fast can change effort, so restore it before checking whether effort needs a write.
        for (const key of ['fastMode', 'effort'] as const) {
          assertCurrent()
          const value = options[key]
          if (value === undefined || next.appliedInputOptions.get(key) === value) {
            continue
          }
          if (!(await waitForPromiseWithSignal(claudeTakesFlagSettings(next), signal))) {
            throw new Error('Claude cannot restore deferred mail settings')
          }
          await waitForPromiseWithSignal(
            setClaudeStructuredOption(next, { key, value }, timeoutMs, assertCurrent),
            signal
          )
        }
        assertCurrent()
      }
    }
  }
}
