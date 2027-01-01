import { refuseLiveInput } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import { peekMcpAppModelContext } from '../../../native-chat/mcp-apps/mcp-app-model-context'
import type { CodexTurnHost, CodexTurnInput } from './codex-structured-turn-contract'
import { inheritedCodexEffort } from '../catalog/codex-structured-session-options'
import { captureCodexMessageCompilerInputs } from '../catalog/codex-structured-service-tier'
import {
  codexMessageInputOptions,
  compileCodexMessageOptions
} from '#shared/agent-session/options/codex-message-compiler'
import { steerCodexTurn } from './codex-structured-turn-steer'
import { checkDispatchAuthority } from './codex-structured-dispatch-authority'
import { StructuredAgentSessionInputNotAdmitted } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import { prepareCodexKickoffTurn, requestCodexTurn } from './codex-structured-message-options'
import { reportedCodexPermissionMode } from '../threads/codex-structured-thread-open'
import { admitCodexTurnPermission } from './codex-structured-turn-permission'
import {
  agentSessionFailureFact,
  providerDiagnosticOf
} from '#shared/agent-session/failures/agent-session-failure'
import type { AgentJournalTurnJoin } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionDispatchOutcome } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { isCodexAppServerRequestError } from '../../app-server/codex-app-server-request-error'
import {
  CodexAppServerTimeoutError,
  isCodexAppServerUnsupportedError
} from '../../app-server/codex-app-server-session'
import { CODEX_SHARED_SERVER_HUNG_MS } from '../../app-server/shared-servers/codex-shared-server-hang-watch'
import { CodexSharedServerLease } from '../../app-server/shared-servers/codex-shared-server-lease'
import { codexSharedServerProblemFacts } from '../../app-server/shared-servers/codex-shared-server-problem-facts'
import {
  reportCodexSharedServerProblem,
  type CodexServerMode
} from '../../app-server/codex-server-launch-telemetry'
import { readCodexTurnId } from '../../app-server/codex-structured-thread-facts'
import { codexStopTarget } from './codex-structured-turn-open-wait'
import { codexDispatchRejection } from './codex-structured-turn-end-settlement'
import { codexTurnModel } from './codex-structured-turn-model'

type TargetedTurnInput = CodexTurnInput & { liveTurnId?: string }

/** The effort carried from `last` to `model`: another model without it runs its own default, if listed. */
function carriedEffort(
  last: { model?: string; effort?: string } | undefined,
  model: string | undefined,
  models: ReturnType<typeof captureCodexMessageCompilerInputs>['models']
): string | undefined {
  if (!last?.effort || last.effort === 'none' || !last.model) {
    return last?.effort
  }
  const listed = models.find((entry) => entry.id === model)
  return !listed?.efforts?.length || listed.efforts.includes(last.effort)
    ? last.effort
    : listed.efforts.find((effort) => effort === listed.defaultEffort)
}

function reconcileCarriedEffort(
  retained: Record<string, string>,
  sameModel: boolean,
  carried: string | undefined
): string | undefined {
  if (sameModel && retained.effort && retained.effort !== carried) {
    // A failed write cannot confirm that the replacement ran.
    delete retained.effort
    return carried
  }
  if (retained.effort && carried) {
    retained.effort = carried
  } else {
    delete retained.effort
  }
  return undefined
}

/** false means correlation capacity refused the send before writing; null turnId means an unnamed answer. */
export async function startCodexTurn(
  host: CodexTurnHost,
  input: TargetedTurnInput & {
    timeoutMs?: number
    onReply?: (reply?: unknown) => void
    onStartEnqueued?: () => void
  }
): Promise<{ turnId: string | null; via: AgentJournalTurnJoin } | false> {
  // Steering has no model override either; reject cross-provider input before it can be sent.
  codexTurnModel(host, input.turnOptions ? input.turnOptions.model : host.options.get('model'))
  // Arm before writing: echoes and turn/started can arrive before the reply.
  if (!host.dispatchEchoes.arm(input.clientMessageId, input.requestedAt)) {
    return false
  }
  // Interrupt-acknowledged turns cannot take steers while awaiting completion.
  const steerable = (turnId: string | null | undefined): turnId is string =>
    typeof turnId === 'string' && turnId !== '' && !host.abortedTurnIds?.has(turnId)
  if (input.liveTurnId !== undefined) {
    const id = input.liveTurnId
    if (host.activeTurnIds?.has(id) && steerable(id)) {
      const steered = await steerCodexTurn(host, id, input)
      if (steered) {
        return steered
      }
    }
    host.dispatchEchoes.disarm(input.clientMessageId)
    refuseLiveInput()
  }
  const { runningTurnId, kickoffModels } = await prepareCodexKickoffTurn(host, input)
  let steered = steerable(runningTurnId) ? await steerCodexTurn(host, runningTurnId, input) : null
  // Retry steering once if another turn opened during the refused request.
  const runningSince = steered ? undefined : [...(host.activeTurnIds ?? [])].at(-1)
  if (steerable(runningSince) && runningSince !== runningTurnId) {
    steered = await steerCodexTurn(host, runningSince, input)
  }
  if (steered) {
    return steered
  }
  let previousApplied = host.appliedTurnOptions
  let previousInput = host.appliedTurnInputOptions
  let retainedApplied: Record<string, string> = {}
  let previousOptions: Map<string, string> | null | undefined
  let requested: Readonly<Record<string, string>> = {}
  let inputChoices: Readonly<Record<string, string | undefined>> = {}
  let requestControls: Record<string, string> = {}
  let replacementEffort: string | undefined
  let enqueued = false
  let discardSettingsAttempt: (() => void) | undefined
  const enqueue = (
    permission: Parameters<Parameters<typeof admitCodexTurnPermission>[2]>[0],
    body = input.body,
    mode = host.permissions?.acquiredMode
  ) => {
    checkDispatchAuthority(host, input.clientMessageId, input.signal, input.isCurrent)
    // turn/start can steer too; a refused steer must not bypass the final policy boundary.
    if (
      host.permissions &&
      mode &&
      mode !== (host.permissions.appliedMode ?? host.permissions.acquiredMode) &&
      codexStopTarget(host) !== null
    ) {
      throw new StructuredAgentSessionInputNotAdmitted(undefined, 'permission')
    }
    previousApplied = host.appliedTurnOptions
    previousInput = host.appliedTurnInputOptions
    inputChoices = input.executionOptions ?? input.turnOptions ?? Object.fromEntries(host.options)
    previousOptions = input.turnOptions ? new Map(host.options) : null
    const choices = input.turnOptions ?? Object.fromEntries(host.options)
    if (input.turnOptions) {
      host.options.clear()
      for (const [key, value] of Object.entries(
        codexMessageInputOptions(inputChoices, {}, input.turnOptions)
      )) {
        host.options.set(key, value)
      }
    }
    const compilerInputs = captureCodexMessageCompilerInputs(host, kickoffModels)
    requested = {
      interactionMode: 'default',
      ...compileCodexMessageOptions(compilerInputs, choices)
    }
    const model = requested.model ?? previousApplied?.model ?? host.reportedOptions?.model
    const sentModel = codexTurnModel(host, model)
    const sent: Record<string, string> = {
      ...requested,
      ...(requested.model !== undefined && sentModel ? { model: sentModel } : {})
    }
    const { interactionMode, ...nativeOptions } = sent
    const last = previousApplied?.effort ? previousApplied : host.reportedOptions
    const sameModel = !!model && last?.model === model
    let carried: string | undefined
    if (inputChoices.effort === undefined && nativeOptions.effort === undefined) {
      carried = sameModel
        ? inheritedCodexEffort(host.catalogAccess, model, last?.effort)
        : carriedEffort(last, model, compilerInputs.models)
    }
    const collaborationMode = {
      mode: interactionMode,
      settings: {
        model: sentModel,
        // A pick dropped as unsupported must not bring back the thread's earlier effort.
        reasoning_effort: nativeOptions.effort ?? carried ?? null,
        developer_instructions: null
      }
    }
    requestControls = {
      ...requested,
      ...(model ? { model } : {}),
      ...(collaborationMode.settings.reasoning_effort
        ? { effort: collaborationMode.settings.reasoning_effort }
        : {})
    }
    retainedApplied = { ...previousApplied }
    replacementEffort = reconcileCarriedEffort(retainedApplied, sameModel, carried)
    const knownInput = { ...previousInput }
    for (const key of new Set([...Object.keys(requested), ...Object.keys(inputChoices)])) {
      delete retainedApplied[key]
      delete knownInput[key]
    }
    host.appliedTurnOptions = retainedApplied
    host.appliedTurnInputOptions = knownInput
    discardSettingsAttempt = host.appliedSettings?.attempt(sent)
    enqueued = true
    input.onStartEnqueued?.()
    // turn/start can steer into a running turn, or one Codex answered but Orca has not yet seen
    // start: an echo in one of these joined it.
    const open = host.activeTurnIds ?? new Set<string>()
    const opening = [
      host.dispatchEchoes.answeredUnopenedTurn(host.threadId, open),
      host.dispatchEchoes.answeredTurnLeftUnopened(host.threadId, open)
    ].filter((turnId): turnId is string => turnId !== null)
    host.dispatchEchoes.expect(input.clientMessageId, host.threadId, 'start', undefined, [
      ...open,
      ...opening
    ])
    const previousMode = host.permissions?.appliedMode
    if (host.permissions && mode) {
      host.permissions.appliedMode = mode
    }
    return {
      kind: 'sent' as const,
      response: requestCodexTurn(
        host,
        'turn/start',
        { body, mcpAppContext: input.mcpAppContext },
        {
          threadId: host.threadId,
          clientUserMessageId: input.clientMessageId,
          ...permission,
          ...nativeOptions,
          collaborationMode
        },
        {
          timeoutMs: input.timeoutMs ?? CODEX_SHARED_SERVER_HUNG_MS,
          onReply: (reply) => {
            // Record before the rest of the reply's stdout chunk is translated.
            const turnId = readCodexTurnId(reply)
            if (turnId) {
              host.dispatchEchoes.repliedTurn(input.clientMessageId, host.threadId, turnId)
            }
            input.onReply?.(reply)
          }
        }
      )
        .catch((error: unknown) => {
          if (
            host.permissions &&
            (isCodexAppServerRequestError(error) || isCodexAppServerUnsupportedError(error))
          ) {
            host.permissions.appliedMode = previousMode
          }
          throw error
        })
        .then((answer) => {
          const applied = reportedCodexPermissionMode({
            ...permission,
            sandbox: permission.sandboxPolicy
          })
          // Successful fresh-turn policy is applied evidence, not a provider readback.
          if (applied && host.reportedOptions) {
            host.reportedOptions.reportedPermissionMode = applied
          }
          return answer
        })
    }
  }
  let answer: unknown
  try {
    answer = await admitCodexTurnPermission(host, input.admitFreshInput, enqueue, input.signal)
  } catch (error) {
    if (!enqueued) {
      host.dispatchEchoes.disarm(input.clientMessageId)
      checkDispatchAuthority(host, input.clientMessageId, input.signal, input.isCurrent)
    }
    if (isCodexAppServerRequestError(error) || isCodexAppServerUnsupportedError(error)) {
      discardSettingsAttempt?.()
      host.appliedTurnOptions = previousApplied
      host.appliedTurnInputOptions = previousInput
      if (previousOptions) {
        host.options.clear()
        for (const [key, value] of previousOptions) {
          host.options.set(key, value)
        }
      }
    }
    throw error
  }
  host.appliedTurnOptions = {
    ...retainedApplied,
    ...requested,
    ...(replacementEffort ? { effort: replacementEffort } : {})
  }
  host.appliedTurnInputOptions = codexMessageInputOptions(
    inputChoices,
    {
      serviceTier: 'default',
      ...requestControls,
      ...previousInput,
      interactionMode: requestControls.interactionMode
    },
    requested
  )
  return { turnId: readCodexTurnId(answer), via: 'start' }
}

/** Replies establish admission; exact echoes establish identity. Timeouts cannot disprove delivery. */
export async function dispatchCodexTurn(
  session: CodexTurnHost,
  input: TargetedTurnInput & { sessionId: string },
  timeoutMs: number | undefined,
  serverMode?: CodexServerMode
): Promise<AgentSessionDispatchOutcome> {
  let answer: { turnId: string | null; via: AgentJournalTurnJoin } | false
  // Capture wire order at reply receipt, before async continuations run.
  let answeredAt: number | undefined
  let replied = false
  let startEnqueued = false
  let openedBefore = 0
  const onReply = (reply?: unknown): void => {
    answeredAt = session.dispatchEchoes.tick()
    if (reply !== undefined) {
      replied = true
    }
  }
  const onStartEnqueued = (): void => {
    startEnqueued = true
    openedBefore = session.dispatchEchoes.openedCount()
  }
  // Taken only once the write may have reached Codex; a send admitted again carries it then.
  const context = peekMcpAppModelContext(input.sessionId)
  try {
    answer = await startCodexTurn(session, {
      ...input,
      ...(context ? { mcpAppContext: context.text } : {}),
      timeoutMs,
      onReply,
      onStartEnqueued
    })
  } catch (error) {
    if (error instanceof StructuredAgentSessionInputNotAdmitted) {
      throw error
    }
    if (isCodexAppServerRequestError(error) || isCodexAppServerUnsupportedError(error)) {
      // Codex answered and declined, so no echo for this write can arrive.
      session.dispatchEchoes.disarm(input.clientMessageId)
      // Declined requests recorded no input; carried stopped messages remain owed.
      return {
        state: 'rejected',
        ...codexDispatchRejection(
          agentSessionFailureFact('providerRejected', {
            detail: providerDiagnosticOf(error),
            neverReachedAgent: true
          })
        )
      }
    }
    // Transport failure may follow a successful write; keep correlation for a later echo.
    context?.delivered()
    if (startEnqueued && error instanceof CodexAppServerTimeoutError) {
      // A timeout is not an answer: keep the send held until reply, echo, refusal or process exit.
      const unanswered =
        !replied &&
        session.dispatchEchoes.heldSends().has(input.clientMessageId) &&
        session.dispatchEchoes.openedCount() === openedBefore &&
        !session.activeTurnIds?.size
      if (!unanswered) {
        // A turn opened without a reply or echo; release the hold so it cannot wait forever after the turn ends.
        session.dispatchEchoes.answered(
          input.clientMessageId,
          answeredAt ?? session.dispatchEchoes.tick()
        )
        throw error
      }
      const watchedBySharedServer =
        session.connection instanceof CodexSharedServerLease &&
        session.connection.watchingUnanswered(session.threadId)
      if (!watchedBySharedServer) {
        const mode: CodexServerMode =
          serverMode ??
          (session.connection instanceof CodexSharedServerLease ? 'shared' : 'dedicated')
        reportCodexSharedServerProblem(
          'hang_retired',
          codexSharedServerProblemFacts(null, 'turn_start_unanswered', {
            error,
            ...(session.codexHome
              ? {
                  launch: {
                    command: '',
                    args: [],
                    cwd: '',
                    env: { CODEX_HOME: session.codexHome }
                  }
                }
              : {}),
            codexVersion: session.launchedCli?.runningVersion ?? undefined,
            mode,
            relayed: Boolean(session.connection.relay),
            reattached: session.connection.relay?.reattached === true
          })
        )
        await session.forceCloseUnexpected?.(error)
      }
      throw error
    }
    session.dispatchEchoes.answered(
      input.clientMessageId,
      answeredAt ?? session.dispatchEchoes.tick()
    )
    throw error
  }
  if (!answer) {
    return { state: 'rejected', ...codexDispatchRejection(agentSessionFailureFact('queueFull')) }
  }
  context?.delivered()
  // An answer read after the turn it names already ended is settled by that end.
  if (answer.turnId) {
    session.dispatchEchoes.bindTurn(
      input.clientMessageId,
      session.threadId,
      answer.turnId,
      answer.via,
      answeredAt
    )
  } else {
    session.dispatchEchoes.answered(
      input.clientMessageId,
      answeredAt ?? session.dispatchEchoes.tick()
    )
  }
  return { state: 'admitted', ranOptions: { ...session.appliedTurnOptions } }
}
