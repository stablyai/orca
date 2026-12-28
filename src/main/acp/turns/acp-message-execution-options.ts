import { needsAcpInteractionMode, withReportedAcpMode } from '../options/acp-session-option-write'
import {
  agentSessionFailureFact,
  providerDiagnostic,
  withProviderDiagnostic
} from '../../../shared/agent-session/failures/agent-session-failure'
import type { AgentSessionExecutionOptions } from '../../../shared/agent-session/options/protocol/agent-session-execution-options'
import { AgentSessionOptionRejectedError } from '../../native-chat/agent-session-wire/options/structured-agent-session-option-error'
import { StructuredAgentSessionInputNotAdmitted } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import { compareAppVersions } from '../../../shared/app-lifecycle/identity/app-version'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { confirmsListedEffortAtSend } from '../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { AcpAgentError } from '../transport/acp-errors'
import { AcpModelCommandRefusedError } from './acp-model-command'
import {
  acpHasHiddenBackgroundWork,
  ompHasUnknownBackgroundWork
} from '../session/acp-child-relay-open-work'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import type { AcpListedChatModel } from '../acp-dialects/acp-dialect'
import { acpEffortOption } from '../options/acp-select-choices'
import {
  assertAcpConfirmedModel,
  modelConfirmationRejected,
  withRequiredAcpModel
} from './acp-model-confirmation'
export { acpTurnModelGuard, assertAcpConfirmedModel } from './acp-model-confirmation'
import {
  acpAuthenticationRequired,
  acpPromptErrorDetail,
  acpSignInRequiredFailure
} from './acp-prompt-failure'
import { isBoundProviderChildExitedError } from '../../native-chat/agent-session-wire/startup/structured-agent-session-acquire-aborts'
import { recordLateModelOutcome } from '../../telemetry/native-chat-switch-outcome'

export type AcpStaleModelRecycle = {
  /** Claims the one recycle a send's message, or with `model` the chat's model, allows. */
  claim: (model?: string) => boolean
  /** Whether Orca's fresh catalog lists `model`; throws if a Stop withdrew the send meanwhile. */
  freshlyListed: (model: string) => Promise<boolean>
}

/** The model command would cancel the turn mail joins; the next prompt applies that pick. */
export function mailModelCommand(
  command: ((value: string) => Promise<void>) | undefined,
  joinsTurn: boolean,
  turns: { readonly running: boolean }
): ((value: string) => Promise<void>) | undefined {
  return command && joinsTurn
    ? async (value) => {
        if (!turns.running) {
          await command(value)
        }
      }
    : command
}

// Validate model and effort before arming a mode that the next prompt will consume.
const controls = ['model', 'thinking', 'effort', 'fastMode'] as const
const modeFirst = ['interactionMode', ...controls] as const
const modeLast = [...controls, 'interactionMode'] as const
type SetMessageOption = (key: (typeof modeFirst)[number], value: string) => Promise<unknown>

export async function applyAcpMessageOptions(
  session: AcpStructuredSession,
  requested: AgentSessionExecutionOptions | undefined,
  setOption: SetMessageOption,
  isCurrent: () => boolean,
  signal?: AbortSignal,
  /** The agent's own model command when its model option is absent or rejects the value. */
  modelCommand?: (value: string) => Promise<void>,
  /** Recycles the child once when a degraded process rejects a model as unknown. */
  staleModel?: AcpStaleModelRecycle
): Promise<boolean> {
  return (
    await prepareAcpMessageOptions(
      session,
      requested,
      setOption,
      isCurrent,
      signal,
      modelCommand,
      staleModel
    )
  ).applied
}

export async function prepareAcpMessageOptions(
  session: AcpStructuredSession,
  requested: AgentSessionExecutionOptions | undefined,
  setOption: SetMessageOption,
  isCurrent: () => boolean,
  signal?: AbortSignal,
  /** The agent's own model command when its model option is absent or rejects the value. */
  modelCommand?: (value: string) => Promise<void>,
  /** Recycles the child once when a degraded process rejects a model as unknown. */
  staleModel?: AcpStaleModelRecycle,
  /** Nobody picked options for a chat app's message, so an effort the model lacks is left out. */
  leavesOutRefusedEffort = false
): Promise<{ applied: boolean; confirmedModel?: string }> {
  if (session.turns?.steerCancel.is('recycling')) {
    return { applied: true }
  }
  requested = withRequiredAcpModel(session, requested)
  if (session.options.modes && !session.turns?.running) {
    requested = withReportedAcpMode(session.options, requested)
  }
  if (!requested) {
    return { applied: true }
  }
  const options = withListedModel(session, requested)
  // Thinking precedes effort, so a model's effort is set on the thinking mode it runs.
  for (const key of session.options.modes ? modeLast : modeFirst) {
    const variant = key === 'effort' ? currentVariant(session, options.model) : undefined
    const value =
      key === 'effort'
        ? offeredEffort(session, options.effort, variant, leavesOutRefusedEffort)
        : options[key]
    if (
      key === 'effort' &&
      value !== undefined &&
      confirmsListedEffortAtSend(session.spec.agent) &&
      session.options.refusesEffort(value)
    ) {
      if (leavesOutRefusedEffort) {
        continue
      }
      throw unavailableEffort(value)
    }
    if (
      value === undefined ||
      (key === 'interactionMode'
        ? !needsAcpInteractionMode(session.options, value)
        : session.options.appliedInput.get(key) === value ||
          (key === 'fastMode' || key === 'thinking'
            ? !session.options.write(key, value)
            : session.options.matchesNativeRestoredOption(key, value) ||
              (key === 'effort' && !variant && !session.options.offersEffort(value))))
    ) {
      continue
    }
    const write = session.options.write(key, value)
    // Effort writes without a thought_level select set the concrete colon-variant model ID directly.
    const staleModelTarget =
      key === 'model'
        ? value
        : key === 'effort' && write && !acpEffortOption(session.options.configOptions)
          ? write.method === 'config'
            ? write.value
            : write.modelId
          : undefined
    try {
      if (key === 'model' && !write) {
        if (!modelCommand) {
          if (session.spec.dialect.requiresModelWrite) {
            throw modelConfirmationRejected(
              'the selected model cannot be applied in this chat. Reopen the chat and try again'
            )
          }
          continue
        }
        await modelCommand(value)
      } else if (write && session.options.adoptSatisfiedWrite(key, value, write)) {
        continue
      } else {
        await setOption(key, value).catch(async (error: unknown) => {
          if (key === 'model' && isCurrent() && error instanceof AcpAgentError) {
            if (modelCommand && session.spec.dialect.modelCommand?.refusedByOption(error)) {
              return modelCommand(value)
            }
            if (
              !signal?.aborted &&
              session.spec.dialect.waitsForLateModel &&
              session.spec.dialect.unknownModelOption?.(error)
            ) {
              return retryLateModelOption(session, value, error, setOption, isCurrent, signal)
            }
          }
          throw error
        })
      }
    } catch (error) {
      signal?.throwIfAborted()
      if (!isCurrent()) {
        return {
          applied:
            Boolean(session.turns?.steerCancel.is('recycling')) && session.journalClosed === null
        }
      }
      if (error instanceof AgentSessionOptionRejectedError) {
        throw error
      }
      if (error instanceof AcpModelCommandRefusedError) {
        if (
          error.reply.unlisted &&
          (await recyclesUnlisted(session, staleModel, value, isCurrent, signal))
        ) {
          throw new StructuredAgentSessionInputNotAdmitted(undefined, 'replaced')
        }
        throw modelCommandRefusal(error, value, await acpAgentUpdate(session))
      }
      if (error instanceof AcpAgentError) {
        if (
          staleModelTarget !== undefined &&
          session.spec.dialect.staleModelOptionError?.(error, staleModelTarget) &&
          sessionIdleForModelRecycle(session) &&
          staleModel?.claim()
        ) {
          throw new StructuredAgentSessionInputNotAdmitted(undefined, 'replaced')
        }
        const detail = acpPromptErrorDetail(session.spec.dialect, error)
        const rejection = acpAuthenticationRequired(session.spec.dialect, error)
          ? acpSignInRequiredFailure(session.spec.dialect, error)
          : key === 'model' && session.spec.dialect.unknownModelOption?.(error)
            ? agentSessionFailureFact('modelUnavailable')
            : undefined
        throw withProviderDiagnostic(
          new AgentSessionOptionRejectedError(error, 'optionRejected', rejection),
          providerDiagnostic(detail, rejection?.kind === 'modelUnavailable' ? 'log' : 'person')
        )
      }
      throw new AgentSessionOptionRejectedError(error)
    }
    if (!isCurrent()) {
      return {
        applied:
          Boolean(session.turns?.steerCancel.is('recycling')) && session.journalClosed === null
      }
    }
    if (variant) {
      const running = currentVariant(session, variant.selected)
      if (running?.base !== variant.base || running.current !== value) {
        session.options.invalidateInput('model')
        throw modelConfirmationRejected(
          'the selected model and effort could not be confirmed. Try again'
        )
      }
      // An effort write invalidates the model even when the same model still runs.
      session.options.adoptOwnWrite('model', variant.selected, variant.base)
    }
  }
  assertAcpConfirmedModel(session, options.model)
  return { applied: true, ...(options.model ? { confirmedModel: options.model } : {}) }
}

async function retryLateModelOption(
  session: AcpStructuredSession,
  model: string,
  error: AcpAgentError,
  setOption: SetMessageOption,
  isCurrent: () => boolean,
  signal?: AbortSignal
): Promise<void> {
  const listed = await session.options.whenModelListed(model, signal)
  if (listed === null) {
    throw error
  }
  const fail = (fallback: 'not_listed' | 'refused_again', cause: unknown): never => {
    let result: 'child_lost' | 'stopped' | 'not_listed' | 'refused_again' = fallback
    if (!isCurrent() || isBoundProviderChildExitedError(signal?.reason)) {
      result = 'child_lost'
    } else if (signal?.aborted) {
      result = 'stopped'
    }
    recordLateModelOutcome(session.spec.agent, result)
    throw cause
  }
  if (!listed || !isCurrent()) {
    fail('not_listed', error)
  }
  try {
    await setOption('model', model)
    recordLateModelOutcome(session.spec.agent, 'recovered')
  } catch (retryError) {
    fail('refused_again', retryError)
  }
}

function currentVariant(session: AcpStructuredSession, selected: string | undefined) {
  if (!session.spec.dialect.chatModelSplitsVariant || !selected?.includes('#')) {
    return undefined
  }
  const base = session.options.currentModel()
  const menu = acpEffortOption(session.options.configOptions)
  if (!base || !menu || !selected.startsWith(`${base}#`)) {
    return undefined
  }
  const effort = selected.slice(base.length + 1)
  return effort ? { base, selected, effort, current: menu.currentValue } : undefined
}

/** Only a model Orca's fresh catalog lists may be missing from this process's own list. */
async function recyclesUnlisted(
  session: AcpStructuredSession,
  staleModel: AcpStaleModelRecycle | undefined,
  model: string,
  isCurrent: () => boolean,
  signal?: AbortSignal
): Promise<boolean> {
  if (!staleModel || !(await waitForPromiseWithSignal(staleModel.freshlyListed(model), signal))) {
    return false
  }
  // The model command holds this send's own steer; any other work keeps the child.
  return isCurrent() && sessionIdleForModelRecycle(session, 1) && staleModel.claim(model)
}

function sessionIdleForModelRecycle(session: AcpStructuredSession, ownHolds = 0): boolean {
  const translator = session.lane?.translator
  return (
    !session.closeRequested &&
    session.journalClosed === null &&
    !session.turns?.running &&
    !session.turns?.holdsSteers(ownHolds) &&
    session.lane?.openTurnId === null &&
    (translator?.backgroundTasks.runningIds.length ?? 0) === 0 &&
    !acpHasHiddenBackgroundWork(translator) &&
    !ompHasUnknownBackgroundWork(session) &&
    (translator?.subagents.openIds.length ?? 0) === 0 &&
    !translator?.agentTurnCalls()?.running
  )
}

/** An unlisted CLI model id becomes the listed model it names; explicit effort and Fast still
 *  win. An id naming none is sent as is, so the agent refuses it. */
function withListedModel(
  session: AcpStructuredSession,
  options: AgentSessionExecutionOptions
): AgentSessionExecutionOptions & Partial<Pick<AcpListedChatModel, 'thinking'>> {
  const { model, ...rest } = options
  const { chatModelIds, unlistedChatModel } = session.spec.dialect
  if (!unlistedChatModel || !model || session.options.appliedInput.get('model') === model) {
    return options
  }
  const { models } = session.options.read()
  const listed = models.map((entry) => entry.id)
  if (listed.includes(chatModelIds?.get(model) ?? model)) {
    return options
  }
  const named = unlistedChatModel?.(model, models)
  if (named) {
    return {
      ...rest,
      model: named.model,
      thinking: named.thinking,
      effort: rest.effort ?? named.effort,
      fastMode: rest.fastMode ?? named.fastMode
    }
  }
  return options
}

function unavailableEffort(value: string) {
  return modelConfirmationRejected(
    `the selected model has no ${value} reasoning effort. Choose another effort and send again`
  )
}

// An override can leave a different effort on an already applied selector.
function offeredEffort(
  session: AcpStructuredSession,
  effort: string | undefined,
  variant: ReturnType<typeof currentVariant>,
  leavesOutRefusedEffort: boolean
) {
  if (variant) {
    if (effort && (effort === variant.current || session.options.offersEffort(effort))) {
      return effort
    }
    if (variant.current === variant.effort) {
      return undefined
    }
    if (!session.options.offersEffort(variant.effort)) {
      if (leavesOutRefusedEffort) {
        return undefined
      }
      throw unavailableEffort(variant.effort)
    }
    return variant.effort
  }
  const alias = effort && session.spec.dialect.chatEffortIds?.get(effort)
  return alias && !session.options.offersEffort(effort) && session.options.offersEffort(alias)
    ? alias
    : effort
}

/** Orca's own words name the agent and the next step; the agent's reply stays a diagnostic. */
function modelCommandRefusal(
  error: AcpModelCommandRefusedError,
  value: string,
  agentUpdate: string | undefined
): Error {
  const { refused, detail, unlisted } = error.reply
  const fact =
    refused === 'notSignedIn'
      ? agentSessionFailureFact('notSignedIn')
      : agentSessionFailureFact('modelUnavailable', {
          detail: providerDiagnostic(value, 'log'),
          ...(agentUpdate ? { agentUpdate } : {}),
          ...(unlisted ? { modelConfirmedGone: true as const } : {})
        })
  return withProviderDiagnostic(
    new AgentSessionOptionRejectedError(error, 'optionRejected', fact),
    providerDiagnostic(detail, 'log')
  )
}

/** The release to update to, when the running agent reports one older than its command needs. */
async function acpAgentUpdate(session: AcpStructuredSession): Promise<string | undefined> {
  const needed = session.spec.dialect.modelCommand?.resolvesSelectorsFrom
  const running = needed
    ? (await session.connection.initialize().catch(() => null))?.agentInfo?.version
    : undefined
  return needed && running && compareAppVersions(running, needed) < 0 ? needed : undefined
}
