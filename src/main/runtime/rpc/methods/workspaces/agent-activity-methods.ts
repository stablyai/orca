import { defineMethod } from '../../core'
import {
  AGENT_ACTIVITY_ORCHESTRATION_METHOD,
  AgentActivityClearParams,
  AgentActivityOrchestrationParams,
  AgentActivitySetReadParams,
  type AgentActivityOrchestrationResult
} from '#shared/rpc-contract/agent-activity/agent-activity-params'
import {
  AGENT_ACTIVITY_MARK_METHOD,
  AGENT_ACTIVITY_MARKS_METHOD,
  AgentActivityMarkParams,
  AgentActivityMarksParams,
  type AgentActivityMarksResult
} from '#shared/rpc-contract/agent-activity/agent-activity-marks-params'
import { activityMarkRegistryForStore } from '../../../client/activity-marks/activity-mark-registry'
import { teammateActivityMarkRegistry } from '../../../client/activity-marks/teammate-activity-marks'
import type { RpcCallerScope } from '../../callers/rpc-caller-scope'
import { ownsHostReadMarks } from '../../../../bots/team-share/teammate-rules'
import type {
  ActivityMarkPatch,
  ActivityMarks
} from '#shared/agent-status/activity-marks/activity-mark-patch'
import type { PaneAgentsPart } from '../../../agent-session/status/pane-agents-part'
import type { RuntimeStore } from '../../../construction/runtime-store-contract'
import type { WorkspaceOverviewPart } from '../../../workspaces/process-listing/workspace-overview-part'
import type { AgentPaneActivityChange } from '#shared/agent-status/presentation/agent-list-status'
import { agentAttentionTurnAt } from '#shared/agent-status/presentation/agent-turn-unread'
import { MEMBER_FILTERED, MEMBER_OWN } from '../../callers/rpc-method-callers'
import { teammateAgentOrchestration } from '../../../../bots/team-share/teammate-workspace-view'

function activityMarksRegistry(host: { requireStore: () => RuntimeStore }) {
  try {
    return activityMarkRegistryForStore(host.requireStore())
  } catch {
    return null
  }
}

function requireActivityMarks(host: { requireStore: () => RuntimeStore }) {
  const registry = activityMarkRegistryForStore(host.requireStore())
  if (!registry) {
    throw new Error('runtime_unavailable')
  }
  return registry
}

/** The caller's own marks: a teammate's are theirs alone, never the owner's (teammate-rules.ts rule 6). */
function callerActivityMarks(context: {
  runtime: { parts: { host: { requireStore: () => RuntimeStore } } }
  callerScope?: RpcCallerScope
}) {
  const scope = context.callerScope
  if (scope?.kind !== 'bot-share') {
    return requireActivityMarks(context.runtime.parts.host)
  }
  const registry = teammateActivityMarkRegistry(
    context.runtime.parts.host.requireStore(),
    scope.accountId
  )
  if (!registry) {
    throw new Error('runtime_unavailable')
  }
  return registry
}

/**
 * The window applies a phone's read, unread or clear with its full rules (notifications, turn checks).
 * With no window (or on timeout/reload), owner changes still land in the host's marks and fallback mirror.
 */
const WINDOWLESS_ERRORS: ReadonlySet<string> = new Set([
  'agent_activity_needs_desktop_window',
  'agent_activity_not_ready',
  'renderer_unavailable',
  'agent_activity_timeout'
])

async function applyOrMarkWithoutWindow(
  context: Parameters<typeof callerActivityMarks>[0] & {
    runtime: {
      parts: {
        agents: Pick<PaneAgentsPart, 'applyAgentPaneActivity'>
        events: { agentList: { noteFallback: (patch: ActivityMarkPatch) => void } }
      }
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
    await runtime.parts.agents.applyAgentPaneActivity(change)
  } catch (error) {
    if (!(error instanceof Error && WINDOWLESS_ERRORS.has(error.message))) {
      throw error
    }
    const registry = requireActivityMarks(runtime.parts.host)
    const patch = fallback(requestedAt, registry.marks())
    if (!patch) {
      throw error
    }
    registry.apply(patch)
    // The window's verdicts predate this: worktree.ps shows it over them until the window publishes these panes.
    runtime.parts.events.agentList.noteFallback(patch)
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
 * after the request stays, as does a manual unread of a later turn, and a pane past `upToTimestamp` is skipped.
 */
function windowlessUnreadPatch(
  paneKeys: readonly string[],
  requestedAt: number,
  marks: ActivityMarks,
  ackVersionBefore: ReadonlyMap<string, number>,
  ackVersionNow: (paneKey: string) => number,
  turnOf: (paneKey: string) => number | undefined,
  upToTimestamp?: number
): ActivityMarkPatch {
  const acknowledged: Record<string, null> = {}
  const unread: Record<string, number> = {}
  for (const key of paneKeys) {
    const turn = turnOf(key)
    if (upToTimestamp !== undefined && turn !== undefined && turn > upToTimestamp) {
      continue
    }
    if (
      (marks.acknowledgedAgentsByPaneKey[key] ?? 0) > requestedAt ||
      ackVersionNow(key) > (ackVersionBefore.get(key) ?? 0)
    ) {
      continue
    }
    acknowledged[key] = null
    // A manual unread of a later turn, marked while this request waited, stays.
    if (turn !== undefined && turn > 0 && (marks.manuallyUnreadTurnsByPaneKey[key] ?? 0) <= turn) {
      unread[key] = turn
    }
  }
  return { acknowledgedAgentsByPaneKey: acknowledged, manuallyUnreadTurnsByPaneKey: unread }
}

/** Each pane's current turn, as worktree.ps rows compare it. */
function agentTurnsOf(
  agents: Pick<PaneAgentsPart, 'readAgentStatusOfPanes'>,
  paneKeys: readonly string[]
): (paneKey: string) => number | undefined {
  const turns = new Map<string, number>()
  for (const status of agents.readAgentStatusOfPanes(paneKeys)) {
    const turn = agentAttentionTurnAt(status)
    const previous = turns.get(status.paneKey)
    turns.set(status.paneKey, previous === undefined ? turn : Math.max(previous, turn))
  }
  return (paneKey) => turns.get(paneKey)
}

/** Mark as read on a workspace reads its agents too; a turn ending after `readAt` stays unread. */
export async function readWorkspaceAgents(
  context: Parameters<typeof applyOrMarkWithoutWindow>[0] & {
    runtime: { parts: { overview: Pick<WorkspaceOverviewPart, 'getWorktreePs'> } }
  },
  workspace: { id: string; hostId?: string },
  readAt: number
): Promise<void> {
  const { overview } = context.runtime.parts
  const { worktrees } = await overview.getWorktreePs(undefined, true, false, workspace.id, {
    agentInventory: true
  })
  const paneKeys = worktrees
    .filter((row) => !row.hostId || !workspace.hostId || row.hostId === workspace.hostId)
    .flatMap((row) => row.agents.map((agent) => agent.paneKey))
  if (paneKeys.length > 0) {
    await applyOrMarkWithoutWindow(
      context,
      { kind: 'read', paneKeys, upToTimestamp: readAt },
      (_requestedAt, marks) => windowlessReadPatch(paneKeys, readAt, marks)
    )
  }
}

// Desktop Agents-list read and clear for paired clients; the next worktree.ps already reflects them.
export const AGENT_ACTIVITY_METHODS = [
  defineMethod({
    name: 'agentActivity.setRead',
    permission: 'workspace',
    share: 'not-shared',
    // Read state lives with the host whose worktree.ps reports it.
    callers: { phone: 'execution-host', teammate: MEMBER_OWN },
    params: AgentActivitySetReadParams,
    handler: async (params, context) => {
      const change = {
        kind: params.read ? ('read' as const) : ('unread' as const),
        paneKeys: params.paneKeys,
        ...(params.upToTimestamp !== undefined ? { upToTimestamp: params.upToTimestamp } : {})
      }
      const canMarkUnreadWithoutWindow = !params.read && ownsHostReadMarks(context.callerScope)
      // The turns and read versions in view when asked: reads or turns arriving while waiting must not be clobbered.
      const turnOf = canMarkUnreadWithoutWindow
        ? agentTurnsOf(context.runtime.parts.agents, params.paneKeys)
        : undefined
      const initialRegistry = canMarkUnreadWithoutWindow
        ? activityMarksRegistry(context.runtime.parts.host)
        : null
      const ackVersionBefore = initialRegistry
        ? new Map(params.paneKeys.map((key) => [key, initialRegistry.ackVersion(key)]))
        : undefined
      await applyOrMarkWithoutWindow(context, change, (requestedAt, marks) =>
        // Read up to the turn the phone showed; the host clamps to its own clock either way.
        params.read
          ? windowlessReadPatch(
              params.paneKeys,
              Math.min(params.upToTimestamp ?? requestedAt, requestedAt),
              marks
            )
          : canMarkUnreadWithoutWindow
            ? windowlessUnreadPatch(
                params.paneKeys,
                requestedAt,
                marks,
                ackVersionBefore ?? new Map(),
                (key) => requireActivityMarks(context.runtime.parts.host).ackVersion(key),
                turnOf ?? (() => undefined),
                params.upToTimestamp
              )
            : null
      )
      if (params.read && ownsHostReadMarks(context.callerScope)) {
        context.runtime.parts.threads.noteRead(params.paneKeys)
        const latestTurnOf =
          params.upToTimestamp === undefined
            ? undefined
            : agentTurnsOf(context.runtime.parts.agents, params.paneKeys)
        const retirablePaneKeys =
          latestTurnOf === undefined
            ? params.paneKeys
            : params.paneKeys.filter((key) => {
                const turn = latestTurnOf(key)
                return turn === undefined || turn <= params.upToTimestamp!
              })
        context.runtime.parts.events.mobileNotifications.retireUnpositionedPaneDeliveries(
          retirablePaneKeys
        )
      }
      return { applied: true }
    }
  }),
  defineMethod({
    name: 'agentActivity.clear',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: MEMBER_OWN },
    params: AgentActivityClearParams,
    handler: async (params, context) => {
      const { paneKeys } = params
      const upToTimestamp =
        params.upToTimestamp === undefined ? undefined : Math.min(params.upToTimestamp, Date.now())
      await applyOrMarkWithoutWindow(
        context,
        { kind: 'clear', paneKeys, ...(upToTimestamp !== undefined ? { upToTimestamp } : {}) },
        (requestedAt, marks) => {
          const cutoff = Math.min(upToTimestamp ?? requestedAt, requestedAt)
          return {
            activityClearedAtByPaneKey: Object.fromEntries(
              paneKeys
                .filter((key) => (marks.activityClearedAtByPaneKey[key] ?? 0) < cutoff)
                .map((key) => [key, cutoff])
            )
          }
        }
      )
      return { applied: true }
    }
  }),
  // Every device's Activity marks live on the host that runs the agents; devices send per-key changes.
  defineMethod({
    name: AGENT_ACTIVITY_MARK_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: MEMBER_OWN },
    params: AgentActivityMarkParams,
    handler: (params, context) => callerActivityMarks(context).apply(params.patch)
  }),
  defineMethod({
    name: AGENT_ACTIVITY_MARKS_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: MEMBER_OWN },
    params: AgentActivityMarksParams,
    handler: (params, context): AgentActivityMarksResult =>
      callerActivityMarks(context).readSince(params.epoch, params.sinceRevision)
  }),
  // Paired desktops nest this host's workers by these; their own graph reply knows only their own Dispatches.
  defineMethod({
    name: AGENT_ACTIVITY_ORCHESTRATION_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: MEMBER_FILTERED },
    params: AgentActivityOrchestrationParams,
    handler: async (params, context): Promise<AgentActivityOrchestrationResult> =>
      (await teammateAgentOrchestration(context)) ??
      context.runtime.parts.crew.readAgentOrchestrationSince(params.sinceRevision)
  })
]
