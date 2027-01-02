// Fill unsaved choices from execution evidence, never startup/config reports or host defaults; and
// receipt the host instructions a taken turn carried.

import type {
  AgentSessionBotContextKeys,
  AgentSessionRecord
} from '#shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionCapabilities } from '#shared/agent-session/capabilities/agent-session-capabilities'
import type { AgentSessionOptionsResult } from '#shared/agent-session/options/protocol/agent-session-options-result'
import type { AgentSessionExecutionOptions } from '#shared/agent-session/options/protocol/agent-session-execution-options'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession,
  StructuredAgentSessionProviderChild
} from '../host/structured-agent-session-host-types'
import { structuredAgentSessionOptionOverridesRefusal } from './structured-agent-session-option-intent'
import {
  commandInputs,
  suppressRanOptionsAfterLaunchClear
} from './structured-agent-session-launch-reset'

type RanOptionsStoreCommand = Extract<
  Parameters<StructuredAgentSessionHostDeps['store']['updateRecord']>[1],
  { kind: 'instructions-key' | 'ran-options' }
>

type RanOptionsContext = {
  deps: {
    store: {
      getRecord: StructuredAgentSessionHostDeps['store']['getRecord']
      updateRecord: (
        sessionId: string,
        command: RanOptionsStoreCommand
      ) => Promise<AgentSessionRecord>
    }
    logger: Pick<StructuredAgentSessionHostDeps['logger'], 'warn'>
    agents: Pick<StructuredAgentSessionHostDeps['agents'], 'definition'>
  }
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>
  now: () => number
}

const BOT_CONTEXT_KEY_FIELDS = [
  'soul',
  'memory',
  'recentChats',
  'idleItems',
  'personTurns',
  'readThrough',
  'sharedLessons'
] as const

function hasRecordedBotContextKeys(
  recorded: AgentSessionBotContextKeys | undefined,
  expected: AgentSessionBotContextKeys
): boolean {
  let checked = false
  for (const field of BOT_CONTEXT_KEY_FIELDS) {
    const expectedValue = expected[field]
    if (expectedValue === undefined) {
      continue
    }
    checked = true
    if (recorded?.[field] !== expectedValue) {
      return false
    }
  }
  return checked
}

type RanOptions = Partial<Record<'model' | 'effort', string>>

type StructuredAgentSessionHandedOptions = {
  clientMessageId?: string
  queuedMessageId?: string
  message?: AgentSessionExecutionOptions
  executed?: Readonly<Record<string, string>>
  observeWorker?: ReturnType<NonNullable<StructuredAgentSessionHostDeps['bindWorkerRuntime']>>
}

/** Per-child reports and a handed-over turn awaiting its first model evidence. */
const childRuns = new WeakMap<
  StructuredAgentSessionProviderChild,
  {
    workerInput?: string
    reported?: RanOptions
    owed?: StructuredAgentSessionHandedOptions
    permission?: string | null
    fallbackModel?: string
    steering?: AgentSessionCapabilities['steering']
  }
>()

function currentChild(context: RanOptionsContext, sessionId: string, fence: number) {
  const child = context.sessions.get(sessionId)?.child
  return child?.fence === fence ? child : null
}

/** Moves the option stamp; the options read decides whether the fallback still outranks the selection. */
export function structuredAgentSessionRuntimeFallbackModel(
  child: StructuredAgentSessionProviderChild
): string | undefined {
  return child.phase === 'ready' ? childRuns.get(child)?.fallbackModel : undefined
}

/** Moves the option stamp when live command discovery changes steering. */
export function structuredAgentSessionRuntimeSteering(
  child: StructuredAgentSessionProviderChild
): AgentSessionCapabilities['steering'] | undefined {
  return child.phase === 'ready' && childRuns.get(child)?.steering === 'inject'
    ? 'inject'
    : undefined
}

/** The current child's startup report or applied evidence; never saved intent or send authority. */
export function structuredAgentSessionRuntimePermission(
  child: StructuredAgentSessionProviderChild | undefined
): { fence: number; mode: string | null } | null {
  const mode = child && childRuns.get(child)?.permission
  return child?.phase === 'ready' && mode !== undefined ? { fence: child.fence, mode } : null
}

export function noteStructuredAgentSessionRuntimeOptions(
  child: StructuredAgentSessionProviderChild,
  reported: AgentSessionOptionsResult['current'],
  initial = false,
  steering?: AgentSessionCapabilities['steering']
): void {
  const previous = childRuns.get(child)
  if ('fallbackModel' in reported) {
    childRuns.set(child, { ...previous, fallbackModel: reported.fallbackModel })
  }
  if (
    reported.reportedPermissionMode !== undefined &&
    (!initial || previous?.permission === undefined)
  ) {
    childRuns.set(child, { ...childRuns.get(child), permission: reported.reportedPermissionMode })
  }
  if (steering !== undefined && (!initial || previous?.steering === undefined)) {
    childRuns.set(child, { ...childRuns.get(child), steering })
  }
}

function reportedRan(reported: AgentSessionOptionsResult['current']): RanOptions | null {
  const { model, effort } = reported
  const filled = reported.defaulted ?? []
  if (!model || model === 'default' || filled.includes('model')) {
    return null
  }
  return { model, ...(effort && !filled.includes('effort') ? { effort } : {}) }
}

/** Resolve delayed model evidence for an already handed-over turn. */
export async function noteStructuredAgentSessionReportedOptions(
  context: RanOptionsContext,
  sessionId: string,
  fence: number,
  reported: AgentSessionOptionsResult['current']
): Promise<boolean> {
  const child = currentChild(context, sessionId, fence)
  const ran = reportedRan(reported)
  if (!child || !ran) {
    return false
  }
  const runs = childRuns.get(child)
  childRuns.set(child, { ...runs, reported: ran })
  if (runs?.owed && ran.model) {
    const owed = runs.owed
    return recordStructuredAgentSessionRanOptions(context, sessionId, fence, {
      ...owed,
      executed: { ...owed.executed, model: ran.model }
    })
  }
  return false
}

export type StructuredAgentSessionRanRecorder = (
  sessionId: string,
  fence: number,
  submission?: { clientMessageId?: string; queuedMessageId?: string }
) => ((handed: StructuredAgentSessionHandedOptions) => Promise<void>) & {
  prepareInput?: () => void
  modelCommand?: () => void
  checkpoint?: () => void
  /** The host instructions and context keys the taken turn vouched for; resolves whether key was written. */
  instructions?: (
    key: string | undefined,
    context: string,
    botContextKeys?: AgentSessionBotContextKeys
  ) => Promise<boolean>
}

/** Capture report identity at input to preserve early reports and avoid stale fallbacks. */
export function createStructuredAgentSessionRanRecorder(
  context: RanOptionsContext,
  sessionId: string,
  fence: number,
  submission?: { clientMessageId?: string; queuedMessageId?: string },
  observeWorker?: StructuredAgentSessionHandedOptions['observeWorker']
): ReturnType<StructuredAgentSessionRanRecorder> {
  const bound = currentChild(context, sessionId, fence)
  const previousInput = bound ? childRuns.get(bound)?.workerInput : undefined
  let checkpoint: { reported?: RanOptions } | undefined
  return Object.assign(
    (handed: StructuredAgentSessionHandedOptions) => {
      const current = bound && currentChild(context, sessionId, fence) === bound
      if (current && submission && (observeWorker || previousInput)) {
        const runs = childRuns.get(bound)
        if (runs?.workerInput === previousInput) {
          childRuns.set(bound, { ...runs, workerInput: submission.clientMessageId })
        }
      }
      return recordStructuredAgentSessionRanOptions(
        context,
        sessionId,
        fence,
        submission
          ? {
              observeWorker: current ? observeWorker : undefined,
              clientMessageId: submission.clientMessageId,
              queuedMessageId: submission.queuedMessageId,
              ...handed
            }
          : handed,
        checkpoint
      ).then(() => undefined)
    },
    {
      prepareInput: () => {
        const child = currentChild(context, sessionId, fence)
        if (child) {
          delete childRuns.get(child)?.owed
          if (
            submission?.clientMessageId &&
            context.sessions.get(sessionId)?.params.provider === 'omp'
          ) {
            commandInputs.set(child, { clientMessageId: submission.clientMessageId })
          }
        }
      },
      modelCommand: () => {
        const child = currentChild(context, sessionId, fence)
        if (child && submission?.clientMessageId) {
          const last = commandInputs.get(child)
          commandInputs.set(child, {
            clientMessageId: submission.clientMessageId,
            ...(last ? { earlier: [...(last.earlier ?? []), last.clientMessageId] } : {})
          })
        }
      },
      checkpoint: () => {
        const child = currentChild(context, sessionId, fence)
        checkpoint = { reported: child ? childRuns.get(child)?.reported : undefined }
      },
      instructions: (
        key: string | undefined,
        instructionsContext: string,
        botContextKeys?: AgentSessionBotContextKeys
      ) =>
        context.deps.store
          .updateRecord(sessionId, {
            kind: 'instructions-key',
            receipt: { sessionId, fence, key, botContextKeys, context: instructionsContext }
          })
          .then((record) =>
            key !== undefined
              ? record.instructionsKey === key
              : botContextKeys !== undefined &&
                hasRecordedBotContextKeys(record.botContextKeys, botContextKeys)
          )
          .catch((error: unknown) => {
            context.deps.logger.warn('recording the instructions a turn carried failed', {
              scope: 'ran-options',
              sessionId,
              error
            })
            return false
          })
    }
  )
}

/** Post-handover bookkeeping failures log without refusing the send. */
async function recordStructuredAgentSessionRanOptions(
  context: RanOptionsContext,
  sessionId: string,
  fence: number,
  handed: StructuredAgentSessionHandedOptions,
  checkpoint?: { reported?: RanOptions }
): Promise<boolean> {
  const child = currentChild(context, sessionId, fence)
  const { store, logger, agents } = context.deps
  const record = store.getRecord(sessionId)
  if (!child || !record) {
    return false
  }
  const { message, executed } = handed
  const runs = childRuns.get(child)
  const reported = runs?.reported
  const newerModel = checkpoint && reported !== checkpoint.reported ? reported?.model : undefined
  if (handed.observeWorker && runs?.workerInput === handed.clientMessageId) {
    handed.observeWorker(
      executed && !executed.model && newerModel ? { ...executed, model: newerModel } : executed
    )
  }
  if (
    suppressRanOptionsAfterLaunchClear(
      context.sessions.get(sessionId),
      child,
      record.options,
      handed
    )
  ) {
    return false
  }
  const model = executed ? (executed.model ?? newerModel) : message?.model
  childRuns.set(child, { ...childRuns.get(child), owed: executed && !model ? handed : undefined })
  if (!model) {
    return false
  }
  // Prefer dispatch proof, else the message's effort; its tier or Fast may not have run.
  const proposed: Readonly<Record<string, string | undefined>> = executed ?? {
    effort: message?.effort
  }
  const ran: Record<string, string> = {}
  for (const [key, value] of Object.entries({ ...proposed, model })) {
    // Persist only choices the agent can accept on future sends.
    if (
      value &&
      !structuredAgentSessionOptionOverridesRefusal(agents, record.provider, { [key]: value })
    ) {
      ran[key] = value
    }
  }
  if (!ran.model) {
    return false
  }
  const beforeModel = record.options?.model
  const beforeEffort = record.options?.effort
  try {
    const updated = await store.updateRecord(sessionId, {
      kind: 'ran-options',
      args: {
        sessionId,
        fence: child.fence,
        model,
        options: ran,
        models: undefined,
        now: context.now()
      }
    })
    return (
      (beforeModel !== ran.model && updated.options?.model === ran.model) ||
      (ran.effort !== undefined &&
        beforeEffort !== ran.effort &&
        updated.options?.effort === ran.effort)
    )
  } catch (error: unknown) {
    logger.warn('recording the options a turn ran failed', {
      scope: 'ran-options',
      sessionId,
      error
    })
    return false
  }
}
