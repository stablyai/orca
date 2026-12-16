import { defineMethod } from '../../core'
import {
  AGENT_ACTIVITY_ORCHESTRATION_METHOD,
  AgentActivityClearParams,
  AgentActivityOrchestrationParams,
  AgentActivitySetReadParams,
  type AgentActivityOrchestrationResult
} from '../../../../../shared/rpc-contract/agent-activity/agent-activity-params'
import {
  AGENT_ACTIVITY_MARK_METHOD,
  AGENT_ACTIVITY_MARKS_METHOD,
  AgentActivityMarkParams,
  AgentActivityMarksParams,
  type AgentActivityMarksResult
} from '../../../../../shared/rpc-contract/agent-activity/agent-activity-marks-params'
import { activityMarkRegistryForStore } from '../../../client/activity-marks/activity-mark-registry'
import { teammateActivityMarkRegistry } from '../../../client/activity-marks/teammate-activity-marks'
import type { RpcCallerScope } from '../../callers/rpc-caller-scope'
import { ownsHostReadMarks } from '../../../../bots/team-share/teammate-rules'
import type {
  ActivityMarkPatch,
  ActivityMarks
} from '../../../../../shared/agent-status/activity-marks/activity-mark-patch'
import type { RuntimeStore } from '../../../construction/runtime-store-contract'
import type { AgentPaneActivityChange } from '../../../../../shared/agent-status/presentation/agent-list-status'
import {
  agentAttentionTurnAt,
  type AgentAttentionTurn
} from '../../../../../shared/agent-status/presentation/agent-turn-unread'

function requireActivityMarks(runtime: { requireStore: () => RuntimeStore }) {
  const registry = activityMarkRegistryForStore(runtime.requireStore())
  if (!registry) {
    throw new Error('runtime_unavailable')
  }
  return registry
}

/** The caller's own marks: a teammate's are theirs alone, never the owner's (teammate-rules.ts rule 6). */
function callerActivityMarks(context: {
  runtime: { requireStore: () => RuntimeStore }
  callerScope?: RpcCallerScope
}) {
  const scope = context.callerScope
  if (scope?.kind !== 'bot-share') {
    return requireActivityMarks(context.runtime)
  }
  const registry = teammateActivityMarkRegistry(context.runtime.requireStore(), scope.accountId)
  if (!registry) {
    throw new Error('runtime_unavailable')
  }
  return registry
}

/**
 * The window applies a phone's read or clear with its full rules (notifications, turn checks). With no window,
 * read, unread and clear still land in the host's marks; unread drops the read cutoff.
 */
// No window, or one whose Activity hasn't published its rows yet: the host's marks still take a read or clear.
// A read or clear applied twice (the window answered late) lands the same, so a timeout falls back too.
const WINDOWLESS_ERRORS: ReadonlySet<string> = new Set([
  'agent_activity_needs_desktop_window',
  'agent_activity_not_ready',
  'renderer_unavailable',
  'agent_activity_timeout'
])

async function applyOrMarkWithoutWindow(
  context: Parameters<typeof callerActivityMarks>[0] & {
    runtime: {
      applyAgentPaneActivity: (change: AgentPaneActivityChange) => Promise<void>
      noteAgentListFallback: (patch: ActivityMarkPatch) => void
    }
  },
  change: AgentPaneActivityChange,
  /** The marks to apply without a window, stamped at `requestedAt`, given the caller's marks now. */
  fallback: (requestedAt: number, marks: ActivityMarks) => ActivityMarkPatch | null
): Promise<void> {
  const { runtime } = context
  // Stamped when asked, not when the window timed out: activity between the two was never seen.
  const requestedAt = Date.now()
  // A teammate's read or clear is their own: it lands in their marks alone, never through the owner's window.
  if (context.callerScope?.kind === 'bot-share') {
    const registry = callerActivityMarks(context)
    const patch = fallback(requestedAt, registry.marks())
    if (!patch) {
      throw new Error('agent_activity_needs_desktop_window')
    }
    registry.apply(patch)
    return
  }
  try {
    await runtime.applyAgentPaneActivity(change)
  } catch (error) {
    if (!(error instanceof Error && WINDOWLESS_ERRORS.has(error.message))) {
      throw error
    }
    const registry = requireActivityMarks(runtime)
    const patch = fallback(requestedAt, registry.marks())
    if (!patch) {
      throw error
    }
    registry.apply(patch)
    // The window's verdicts predate this: worktree.ps shows it over them until the window publishes these panes.
    runtime.noteAgentListFallback(patch)
  }
}

/** A window's read: the read cutoff, and dropping a manual unread at or before it (one past it marks a later turn). */
function windowlessReadPatch(
  paneKeys: readonly string[],
  cutoff: number,
  marks: ActivityMarks
): ActivityMarkPatch {
  const acknowledged: Record<string, number> = {}
  const unread: Record<string, null> = {}
  for (const key of paneKeys) {
    acknowledged[key] = cutoff
    const marked = marks.manuallyUnreadTurnsByPaneKey[key]
    if (marked !== undefined && marked <= cutoff) {
      unread[key] = null
    }
  }
  return { acknowledgedAgentsByPaneKey: acknowledged, manuallyUnreadTurnsByPaneKey: unread }
}

/**
 * A window's unread: drop the read cutoff and hold the pane's current turn as manually unread, so a client
 * showing the pane doesn't read it straight back and a working turn reads unread too. A read that landed
 * after the request stays, as does a manual unread of a later turn.
 */
function windowlessUnreadPatch(
  paneKeys: readonly string[],
  requestedAt: number,
  marks: ActivityMarks,
  turnOf: (paneKey: string) => number | undefined
): ActivityMarkPatch {
  const acknowledged: Record<string, null> = {}
  const unread: Record<string, number> = {}
  for (const key of paneKeys) {
    if ((marks.acknowledgedAgentsByPaneKey[key] ?? 0) > requestedAt) {
      continue
    }
    acknowledged[key] = null
    const turn = turnOf(key)
    // A manual unread of a later turn, marked while this request waited, stays.
    if (turn !== undefined && turn > 0 && (marks.manuallyUnreadTurnsByPaneKey[key] ?? 0) <= turn) {
      unread[key] = turn
    }
  }
  return { acknowledgedAgentsByPaneKey: acknowledged, manuallyUnreadTurnsByPaneKey: unread }
}

/** Each pane's current turn, as worktree.ps rows compare it. */
function agentTurnsOf(
  runtime: {
    readAgentStatusOfPanes: (
      paneKeys: readonly string[]
    ) => (AgentAttentionTurn & { paneKey: string })[]
  },
  paneKeys: readonly string[]
): (paneKey: string) => number | undefined {
  const turns = new Map(
    runtime
      .readAgentStatusOfPanes(paneKeys)
      .map((status) => [status.paneKey, agentAttentionTurnAt(status)] as const)
  )
  return (paneKey) => turns.get(paneKey)
}

// Desktop Agents-list read and clear for paired clients; the next worktree.ps already reflects them.
export const AGENT_ACTIVITY_METHODS = [
  defineMethod({
    name: 'agentActivity.setRead',
    permission: 'workspace',
    share: 'not-shared',
    params: AgentActivitySetReadParams,
    handler: async (params, context) => {
      const change = {
        kind: params.read ? ('read' as const) : ('unread' as const),
        paneKeys: params.paneKeys,
        ...(params.read && params.upToTimestamp !== undefined
          ? { upToTimestamp: params.upToTimestamp }
          : {})
      }
      // The turns in view when asked: one that starts while the window answers is not the one marked.
      const turnOf = params.read ? undefined : agentTurnsOf(context.runtime, params.paneKeys)
      await applyOrMarkWithoutWindow(context, change, (requestedAt, marks) =>
        // Read up to the turn the phone showed; the host clamps to its own clock either way.
        params.read
          ? windowlessReadPatch(
              params.paneKeys,
              Math.min(params.upToTimestamp ?? requestedAt, requestedAt),
              marks
            )
          : // Only while the owner's worktree.ps reads the host's marks: a published verdict would keep the
            // pane read, and a teammate's rows carry no read state to show it.
            ownsHostReadMarks(context.callerScope) && context.runtime.readWindowlessMarks() !== null
            ? windowlessUnreadPatch(
                params.paneKeys,
                requestedAt,
                marks,
                turnOf ?? (() => undefined)
              )
            : null
      )
      return { applied: true }
    }
  }),
  defineMethod({
    name: 'agentActivity.clear',
    permission: 'workspace',
    share: 'not-shared',
    params: AgentActivityClearParams,
    handler: async (params, context) => {
      await applyOrMarkWithoutWindow(
        context,
        { kind: 'clear', paneKeys: params.paneKeys },
        (requestedAt, marks) => ({
          // A window that cleared late already holds a cutoff at or past the request: leave it.
          activityClearedAtByPaneKey: Object.fromEntries(
            params.paneKeys
              .filter((key) => (marks.activityClearedAtByPaneKey[key] ?? 0) < requestedAt)
              .map((key) => [key, requestedAt])
          )
        })
      )
      return { applied: true }
    }
  }),
  // Every device's Activity marks live on the host that runs the agents; devices send per-key changes.
  defineMethod({
    name: AGENT_ACTIVITY_MARK_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    params: AgentActivityMarkParams,
    handler: (params, context) => callerActivityMarks(context).apply(params.patch)
  }),
  defineMethod({
    name: AGENT_ACTIVITY_MARKS_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    params: AgentActivityMarksParams,
    handler: (params, context): AgentActivityMarksResult =>
      callerActivityMarks(context).readSince(params.epoch, params.sinceRevision)
  }),
  // Paired desktops nest this host's workers by these; their own graph reply knows only their own Dispatches.
  defineMethod({
    name: AGENT_ACTIVITY_ORCHESTRATION_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    params: AgentActivityOrchestrationParams,
    handler: async (params, { runtime }): Promise<AgentActivityOrchestrationResult> =>
      runtime.readAgentOrchestrationSince(params.sinceRevision)
  })
]
