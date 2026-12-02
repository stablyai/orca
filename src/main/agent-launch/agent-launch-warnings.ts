import type { AgentLaunchIntent } from '../../shared/agent-launch/contracts/agent-launch-intent'
import { STRUCTURED_ACCOUNT_ENV_IGNORED_WARNING } from '../../shared/agent-launch/startup/agent-launch-account-env'
import {
  NO_CREATE_WARNING,
  appendCreateWarningNote,
  combineCreateWarnings,
  createWarningFields,
  type CreateWarning,
  type CreateWarningDetails
} from '../../shared/worktree/creation/create-warning-details'
import { createWarningOf } from '../../shared/worktree/creation/create-warning-details-schema'

export function combineLaunchWarnings(
  create: string | undefined,
  surface: string | undefined
): string | undefined {
  if (!create || !surface) {
    return create ?? surface
  }
  return `${create} Also ${surface[0].toLowerCase()}${surface.slice(1)}`
}

/** `combineLaunchWarnings` as an accumulator join. */
export function joinLaunchWarnings(current: string | undefined, next: string): string {
  return combineLaunchWarnings(current, next) ?? next
}

/** One bound warning pair from received pairs, joined in launch order; stale details never travel on. */
export function launchWarningFields(...sources: { warning?: string; warningDetails?: unknown }[]): {
  warning?: string
  warningDetails?: CreateWarningDetails
} {
  return createWarningFields(
    sources.reduce<CreateWarning>(
      (acc, source) => combineCreateWarnings(acc, createWarningOf(source), joinLaunchWarnings),
      NO_CREATE_WARNING
    )
  )
}

/** A workspace create's pair with its lineage notes joined after it, as the launch reports them. */
export function workspaceCreateLaunchWarningFields(result: {
  warning?: string
  warningDetails?: unknown
  warnings?: readonly { message?: string }[]
}): { warning?: string; warningDetails?: CreateWarningDetails } {
  return createWarningFields(
    (result.warnings ?? []).reduce<CreateWarning>(
      (acc, lineage) =>
        lineage.message ? appendCreateWarningNote(acc, lineage.message, joinLaunchWarnings) : acc,
      createWarningOf(result)
    )
  )
}

export function ignoredStructuredLaunchInputsWarning(
  intent: AgentLaunchIntent
): { warning: string; warningDetails?: CreateWarningDetails } | undefined {
  const notes = [
    intent.agentArgs === undefined
      ? undefined
      : 'Started a structured chat session using saved agent Arguments; the per-launch argument override was ignored.',
    // Credential directories stay host-derived.
    intent.accountEnv ? STRUCTURED_ACCOUNT_ENV_IGNORED_WARNING : undefined
  ]
  const { warning, warningDetails } = createWarningFields(
    notes.reduce<CreateWarning>(
      (acc, note) => (note ? appendCreateWarningNote(acc, note, joinLaunchWarnings) : acc),
      NO_CREATE_WARNING
    )
  )
  return warning ? { warning, ...(warningDetails ? { warningDetails } : {}) } : undefined
}
