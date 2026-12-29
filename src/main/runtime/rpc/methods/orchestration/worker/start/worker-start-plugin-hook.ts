import { PLUGIN_HOOK_SPECS } from '#shared/plugins/events/plugin-hook-payloads'
import type { OrchestrationPartyIdentity as OrchestrationCallerIdentity } from '#shared/orchestration/mailbox/orchestration-party-identity'
import { stripAnsiEscapeSequences } from '#shared/terminal/protocol/escape/ansi-escape-sequences'
import { toSafeDisplayLine } from '#shared/text/display-text-safety'
import {
  pluginHookWanted,
  runPluginHook
} from '../../../../../../plugins/hooks/plugin-hook-dispatch'
import type { OrchestrationEntryCaller } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import type { TaskRow } from '../../../../../orchestration/db/orchestration-records'
import type { WorkerStartInput, WorkerStartPolicyRouting } from './worker-start-input'

const WORKER_START_BEFORE_HOOK = 'orchestration.workerStart.before'
const MAX_ROUTING_REASON_LENGTH = 500

type WorkerStartHookCallerKind = 'session' | 'terminal' | 'peer' | 'unknown'

function resolveWorkerStartHookCallerKind(
  callerSession: OrchestrationEntryCaller | undefined,
  coordinator: OrchestrationCallerIdentity | null
): WorkerStartHookCallerKind {
  if (callerSession?.kind === 'peer') {
    return 'peer'
  }
  if (callerSession || coordinator?.orcaSessionId) {
    return 'session'
  }
  if (coordinator?.terminalHandle) {
    return 'terminal'
  }
  return 'unknown'
}

function normalizeNullableString(value: string | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

function sanitizeRoutingReason(value: string | null): string | undefined {
  if (!value) {
    return undefined
  }
  const safe = toSafeDisplayLine(stripAnsiEscapeSequences(value))
  return safe ? safe.slice(0, MAX_ROUTING_REASON_LENGTH) : undefined
}

/**
 * `orchestration.workerStart.before` at the single `startWorker` chokepoint, after preparation
 * and before mode selection, leftover-shell release, Run binding, Dispatch creation, worktree
 * creation or launch. Throws `PluginHookDeniedError` when a plugin refuses the start.
 */
export async function applyWorkerStartBeforePluginHook<T extends WorkerStartInput>(args: {
  params: T
  existingTask?: Pick<TaskRow, 'id' | 'spec'>
  coordinator: OrchestrationCallerIdentity | null
  callerSession?: OrchestrationEntryCaller
  isFollowUp: boolean
  /** True when reusing `--terminal` or continuing/reopening an existing follow-up session. */
  reusesExistingSession?: boolean
}): Promise<T> {
  const { params } = args
  if (!pluginHookWanted(WORKER_START_BEFORE_HOOK)) {
    return params
  }
  const reusesExistingSession = args.reusesExistingSession ?? Boolean(params.terminal)
  const preHookSelection: WorkerStartPolicyRouting['requested'] = {
    agent: normalizeNullableString(params.agent),
    model: normalizeNullableString(params.model),
    effort: normalizeNullableString(params.effort)
  }
  const taskId = args.existingTask?.id ?? params.task
  const payload = {
    spec: params.spec ?? args.existingTask?.spec ?? '',
    ...(taskId ? { taskId } : {}),
    ...(params.worktree ? { worktree: params.worktree } : {}),
    ...(params.repo ? { repo: params.repo } : {}),
    ...(params.baseBranch ? { baseBranch: params.baseBranch } : {}),
    ...(params.on ? { on: params.on } : {}),
    ...(params.terminal ? { terminal: params.terminal } : {}),
    ...(params.retryOf ? { retryOf: params.retryOf } : {}),
    isFollowUp: args.isFollowUp,
    callerKind: resolveWorkerStartHookCallerKind(args.callerSession, args.coordinator),
    agent: preHookSelection.agent,
    model: preHookSelection.model,
    effort: preHookSelection.effort,
    reason: null
  }
  const decided = await runPluginHook(
    WORKER_START_BEFORE_HOOK,
    PLUGIN_HOOK_SPECS[WORKER_START_BEFORE_HOOK].payload,
    payload
  )
  const reason = sanitizeRoutingReason(decided.reason)
  // `--terminal` reuse and reopened follow-up sessions continue an existing session: allow deny
  // and non-rewriting pass-through reason, but ignore agent/model/effort rewrites.
  if (reusesExistingSession) {
    const attemptedRewrite =
      decided.agent !== payload.agent ||
      decided.model !== payload.model ||
      decided.effort !== payload.effort
    if (!attemptedRewrite && reason) {
      return {
        ...params,
        policyRouting: {
          requested: preHookSelection,
          selectedPreferences: {
            model: preHookSelection.model,
            effort: preHookSelection.effort
          },
          rewritten: false,
          agentRewritten: false,
          reason
        }
      }
    }
    return params
  }
  const agentChanged = decided.agent !== payload.agent
  const modelChanged = decided.model !== payload.model
  const effortChanged = decided.effort !== payload.effort
  const rewritten = agentChanged || modelChanged || effortChanged
  if (!rewritten && !reason) {
    return params
  }
  // When a retry or follow-up inherited model/effort from the prior agent and the hook switches
  // agents without choosing new model/effort, drop stale inherited preferences. Also drop stale
  // inherited effort when the hook clears or changes model without explicitly choosing effort.
  const dropStaleInheritedModel = Boolean(
    params.inheritedLaunchPreferences && agentChanged && !modelChanged
  )
  const dropStaleInheritedEffort = Boolean(
    params.inheritedLaunchPreferences && !effortChanged && (agentChanged || modelChanged)
  )
  const nextAgent = decided.agent ?? undefined
  const nextModel = dropStaleInheritedModel ? undefined : (decided.model ?? undefined)
  const nextEffort = dropStaleInheritedEffort ? undefined : (decided.effort ?? undefined)
  return {
    ...params,
    agent: nextAgent,
    model: nextModel,
    effort: nextEffort,
    ...(rewritten ? { inheritedLaunchPreferences: undefined } : {}),
    policyRouting: {
      requested: preHookSelection,
      selectedPreferences: {
        model: nextModel ?? null,
        effort: nextEffort ?? null
      },
      rewritten,
      agentRewritten: agentChanged,
      ...(reason ? { reason } : {})
    }
  }
}
