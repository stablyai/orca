import type { ClaudeWorkMove } from '../../child-work/claude-running-step'
import { setTimeout as delay } from 'node:timers/promises'
import type { PermissionMode } from '@anthropic-ai/claude-agent-sdk'
import { claudeBuildPermissionMode } from '../permissions/claude-plan-approval-mode'
import {
  claudePermissionPickHolds,
  recordClaudeBuildMode
} from '../permissions/claude-permission-picks'
import {
  claudeBypassRefused,
  claudeInPlan,
  claudeOwesFullAccessFallback
} from '../permissions/claude-full-access-refusal'
import {
  claimClaudePermissionModeRequest,
  ClaudePermissionModeUnsettled,
  setClaudeAllowedPermissionMode
} from '../permissions/claude-permission-mode-ladder'
import { grantClaudeAttachmentFolders } from '../permissions/claude-attachment-folder-grant'
import { backgroundClaudeWorkForSteer } from '../turns/claude-steer-background-work'
import { claudeModelCommand, readClaudeModelCommand } from '../turns/claude-model-command'
import { claudeExecutionObservations } from '../turns/claude-structured-execution-observations'
import { ClaudeDispatchContentError } from '../dispatch/claude-structured-dispatch-content'
import { claudeInputTarget, dispatchClaudeTurn } from '../dispatch/claude-structured-dispatch'
import {
  syncClaudeTurnBackgroundCompaction,
  type ClaudeDispatchDeps
} from './claude-background-compaction'
import type { StructuredAgentSessionAdapter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { AgentSessionExecutionOptions } from '../../../../shared/agent-session/options/protocol/agent-session-execution-options'
import { AgentSessionOptionRejectedError } from '../../../native-chat/agent-session-wire/options/structured-agent-session-option-error'
import { StructuredAgentSessionInputNotAdmitted } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import { AgentSessionPreDispatchError } from '../../../native-chat/agent-session-wire/operations/structured-agent-session-operation-settlement'
import {
  createStructuredAgentSessionLogger,
  neverThrowingStructuredAgentSessionLogger,
  type StructuredAgentSessionLogger
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import {
  claudeKeepsLevelUnderUltracode,
  claudeTakesFlagSettings,
  setClaudeStructuredOption
} from './claude-structured-options'
import type { ClaudeSession } from '../claude-structured-session-state'
import {
  applyKeptClaudeModeOwed,
  askKeptBypassLeavingPlan,
  keptCliRefusedFlagSettings,
  sendKeptPickMadeLeavingPlan
} from '../../relay/claude-kept-permission'
import {
  isAbortSignalReason,
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../shared/concurrency/abort-signal-reason'

const defaultLogger = createStructuredAgentSessionLogger()

export async function applyClaudeMessageOptions(
  session: ClaudeSession,
  options: AgentSessionExecutionOptions,
  timeoutMs: number | undefined,
  signal?: AbortSignal
): Promise<void> {
  await applyClaudeModelOptions(session, options, timeoutMs, signal)
  await applyClaudeMessageMode(session, options, timeoutMs, signal)
}

/** What a reply or a /compact runs on; a /compact needs no permission mode. */
export async function applyClaudeModelOptions(
  session: ClaudeSession,
  options: Pick<AgentSessionExecutionOptions, 'model' | 'effort' | 'ultracode' | 'fastMode'>,
  timeoutMs: number | undefined,
  signal?: AbortSignal
): Promise<void> {
  throwIfSignalAborted(signal)
  const model = options.model
  // Claude owns the model after a refusal fallback until a pick, which is sent even if unchanged.
  const fallback = session.modelFallback
  const commanded = session.commandedModel
  if (
    model &&
    (fallback?.picked ||
      (session.appliedInputOptions.get('model') !== model &&
        model !== fallback?.replaced &&
        (model === commanded?.model || !commanded?.replaced.includes(model))))
  ) {
    await waitForPromiseWithSignal(
      setClaudeStructuredOption(session, { key: 'model', value: model }, timeoutMs),
      signal
    )
  }

  throwIfSignalAborted(signal)
  // Saved choices stay saved for a CLI that can apply them; this one runs on its own.
  const takesFlagSettings =
    (options.effort !== undefined ||
      options.ultracode !== undefined ||
      options.fastMode !== undefined) &&
    (await claudeTakesFlagSettings(session))
  throwIfSignalAborted(signal)
  const ultracode = takesFlagSettings ? options.ultracode : undefined
  // An older client turned it on as the level; a setting held from before would turn it back off.
  if (
    options.effort === 'ultracode' &&
    ultracode === undefined &&
    session.options.delete('ultracode')
  ) {
    session.appliedInputOptions.delete('ultracode')
    session.appliedInputOptions.delete('effort')
  }
  // Before the level, whose write repeats it.
  if (
    ultracode !== undefined &&
    session.appliedInputOptions.get('ultracode') !== ultracode &&
    (await claudeKeepsLevelUnderUltracode(session))
  ) {
    await waitForPromiseWithSignal(
      setClaudeStructuredOption(session, { key: 'ultracode', value: ultracode }, timeoutMs).catch(
        (error: unknown) => keptCliRefusedFlagSettings(session, error)
      ),
      signal
    )
  }

  throwIfSignalAborted(signal)
  const effort = takesFlagSettings ? options.effort : undefined
  if (effort && session.appliedInputOptions.get('effort') !== effort) {
    await waitForPromiseWithSignal(
      setClaudeStructuredOption(session, { key: 'effort', value: effort }, timeoutMs).catch(
        (error: unknown) => keptCliRefusedFlagSettings(session, error)
      ),
      signal
    )
  }

  throwIfSignalAborted(signal)
  const fastMode = takesFlagSettings ? options.fastMode : undefined
  if (fastMode !== undefined && session.appliedInputOptions.get('fastMode') !== fastMode) {
    await waitForPromiseWithSignal(
      setClaudeStructuredOption(session, { key: 'fastMode', value: fastMode }, timeoutMs).catch(
        (error: unknown) => keptCliRefusedFlagSettings(session, error)
      ),
      signal
    )
  }
  throwIfSignalAborted(signal)
}

async function applyClaudeMessageMode(
  session: ClaudeSession,
  options: AgentSessionExecutionOptions,
  timeoutMs: number | undefined,
  signal: AbortSignal | undefined
): Promise<void> {
  await waitForPromiseWithSignal(applyKeptClaudeModeOwed(session, timeoutMs), signal)
  if (options.interactionMode !== undefined) {
    if (options.interactionMode === 'plan') {
      claimClaudePermissionModeRequest(session)
      // Recorded ahead of the answer, so a live pick meanwhile only records its mode for later.
      const before = session.appliedInputOptions.get('interactionMode')
      session.appliedInputOptions.set('interactionMode', 'plan')
      try {
        await waitForPromiseWithSignal(
          session.connection.setPermissionMode('plan', { timeoutMs }),
          signal
        )
      } catch (error) {
        if (before === undefined) {
          session.appliedInputOptions.delete('interactionMode')
        } else {
          session.appliedInputOptions.set('interactionMode', before)
        }
        throw error
      }
    } else {
      await waitForClaudeStartupSettings(session, signal)
      const leavingPlan = claudeInPlan(session)
      const asked = leavingPlan ? askKeptBypassLeavingPlan(session, timeoutMs) : undefined
      if (asked) {
        await waitForPromiseWithSignal(asked, signal)
      }
      const refused = claudeBypassRefused(session)
      // A live pick during this write goes out behind it and records its own mode.
      const holds = claudePermissionPickHolds(session)
      // A refused Full access chat already running its fallback needs no write.
      const written =
        !leavingPlan && refused && !claudeOwesFullAccessFallback(session)
          ? null
          : await waitForPromiseWithSignal(
              writeClaudeBuildMode(session, timeoutMs, !leavingPlan && refused, holds),
              signal
            )
      const sent = leavingPlan
        ? await waitForPromiseWithSignal(
            sendKeptPickMadeLeavingPlan(session, written, holds, timeoutMs),
            signal
          )
        : { mode: written, holds }
      session.appliedInputOptions.set('interactionMode', options.interactionMode)
      if (sent.mode !== null) {
        recordClaudeBuildMode(session, sent.holds, sent.mode)
      }
    }
  } else {
    await applyClaudeFullAccessFallback(session, timeoutMs, signal)
  }
  throwIfSignalAborted(signal)
}

const CLAUDE_STARTUP_SETTINGS_WAIT_MS = 5_000

/** A failed switch leaves Claude's mode unknown, so the recorded fallback goes: the warning waits
 *  and the next input asks again. It fails the input only where the chat may still be in Plan,
 *  unless Claude accepted a step out of it, or where the chat picked the mode itself. */
function writeClaudeBuildMode(
  session: ClaudeSession,
  timeoutMs: number | undefined,
  tolerate: boolean,
  holds: () => boolean
): Promise<PermissionMode | null> {
  return setClaudeAllowedPermissionMode(session, claudeBuildPermissionMode(session), {
    timeoutMs
  }).catch((error: unknown) => {
    if (!tolerate && !(error instanceof ClaudePermissionModeUnsettled)) {
      throw error
    }
    recordClaudeBuildMode(session, holds, null)
    return null
  })
}

/** A Full access chat's first send waits briefly for the startup settings read that says
 *  whether Claude allows it, so one write usually settles the mode. */
async function waitForClaudeStartupSettings(
  session: ClaudeSession,
  signal: AbortSignal | undefined
): Promise<void> {
  if (
    session.launchIntent?.permissionMode === 'bypassPermissions' &&
    session.bypassDisabled === undefined &&
    !session.firstRootInit &&
    session.startupSettings
  ) {
    await waitForPromiseWithSignal(
      Promise.race([
        session.startupSettings,
        delay(CLAUDE_STARTUP_SETTINGS_WAIT_MS, undefined, { ref: false, signal })
      ]),
      signal
    )
  }
}

/** Claude starts a refused Full access chat in its own fallback; the chat's is Approve for me. A
 *  failed switch leaves the send to run as Claude stands (the next send tries again). */
async function applyClaudeFullAccessFallback(
  session: ClaudeSession,
  timeoutMs: number | undefined,
  signal: AbortSignal | undefined
): Promise<void> {
  await waitForClaudeStartupSettings(session, signal)
  if (!claudeOwesFullAccessFallback(session)) {
    return
  }
  const holds = claudePermissionPickHolds(session)
  const mode = await waitForPromiseWithSignal(
    writeClaudeBuildMode(session, timeoutMs, true, holds),
    signal
  )
  if (mode !== null) {
    recordClaudeBuildMode(session, holds, mode)
  }
}

export async function dispatchClaudeMessage(
  session: ClaudeSession,
  input: Parameters<StructuredAgentSessionAdapter['dispatch']>[0],
  timeoutOrDeps?: number | ClaudeDispatchDeps,
  loggerArg?: StructuredAgentSessionLogger
): ReturnType<typeof dispatchClaudeTurn> {
  const deps = typeof timeoutOrDeps === 'object' ? timeoutOrDeps : undefined
  const timeoutMs = typeof timeoutOrDeps === 'number' ? timeoutOrDeps : deps?.requestTimeoutMs
  const logger = loggerArg ?? deps?.logger ?? defaultLogger
  let ranOptions: Record<string, string> = {}
  const command = readClaudeModelCommand(input.body)
  const outcome = await dispatchClaudeTurn(session, input, async (readSkill) => {
    try {
      input.signal?.throwIfAborted()
      input.onInputPreparation?.()
      const picks = session.modelPicks
      let steers =
        session.translator?.openTurnHasInputWork === true &&
        input.body.from?.orchestration?.message !== 'mail-notice'
      let moveWork: ClaudeWorkMove | undefined
      if (steers) {
        moveWork = await waitForPromiseWithSignal(
          backgroundClaudeWorkForSteer(session, input, logger),
          input.signal
        )
        // The turn can end during the wait; then this is a plain send with its own choices.
        steers = session.translator?.openTurnHasInputWork === true
      }
      // Input joining a running turn runs on the choices Claude already has;
      // new choices apply at the next new turn.
      const target = claudeInputTarget(session)
      const freshTurn = target === null
      const messageOptions = freshTurn ? input.executionOptions : undefined
      // Claude's refusal mode is no choice of the chat's, so any input moves it to the fallback.
      if (messageOptions && !readSkill) {
        await applyClaudeModelOptions(session, messageOptions, timeoutMs, input.signal)
      }
      await (messageOptions !== undefined
        ? applyClaudeMessageMode(session, messageOptions, timeoutMs, input.signal)
        : // A steer too: no input goes out in a looser mode than the one picked.
          waitForPromiseWithSignal(applyKeptClaudeModeOwed(session, timeoutMs), input.signal).then(
            () => applyClaudeFullAccessFallback(session, timeoutMs, input.signal)
          ))
      if (readSkill) {
        await readSkill(target)
        if (messageOptions) {
          await applyClaudeModelOptions(session, messageOptions, timeoutMs, input.signal)
          await applyClaudeFullAccessFallback(session, timeoutMs, input.signal)
        }
      }
      if (freshTurn) {
        await syncClaudeTurnBackgroundCompaction({
          session,
          backgroundCompaction: deps?.backgroundCompaction,
          timeoutMs,
          logger,
          signal: input.signal
        })
      }
      await waitForPromiseWithSignal(
        grantClaudeAttachmentFolders(session, {
          sessionId: input.sessionId,
          timeoutMs,
          logger
        }),
        input.signal
      )
      const modelCommand =
        command === null
          ? undefined
          : await waitForPromiseWithSignal(
              claudeModelCommand(session, input, command, picks, timeoutMs),
              input.signal
            )
      input.signal?.throwIfAborted()
      await input.beforeDispatch?.()
      input.onExecutionSnapshot?.()
      ranOptions = claudeExecutionObservations(session)
      if (messageOptions?.model && ranOptions.model !== messageOptions.model) {
        delete ranOptions.model
        // A `/model` message's init still names the model it replaces.
        session.turnModelOwed = command === null
      }
      return { moveWork: steers ? moveWork : undefined, ...(modelCommand ? { modelCommand } : {}) }
    } catch (error) {
      if (error instanceof ClaudeDispatchContentError) {
        throw error
      }
      neverThrowingStructuredAgentSessionLogger(logger).warn(
        'applying Claude message choices failed',
        {
          scope: 'claude-message-options',
          sessionId: input.sessionId,
          clientMessageId: input.clientMessageId,
          error
        }
      )
      throw error instanceof AgentSessionOptionRejectedError ||
        error instanceof AgentSessionPreDispatchError ||
        error instanceof StructuredAgentSessionInputNotAdmitted ||
        isAbortSignalReason(input.signal, error)
        ? error
        : new AgentSessionOptionRejectedError(error)
    }
  })
  // Keep an explicit snapshot, even empty, to prevent fallback to configured choices.
  return outcome.state === 'accepted' || outcome.state === 'admitted'
    ? { ...outcome, ranOptions }
    : outcome
}
