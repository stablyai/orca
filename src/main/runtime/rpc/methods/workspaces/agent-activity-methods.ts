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
import type { ActivityMarkPatch } from '../../../../../shared/agent-status/activity-marks/activity-mark-patch'
import type { RuntimeStore } from '../../../construction/runtime-store-contract'
import type { AgentPaneActivityChange } from '../../../../../shared/agent-status/presentation/agent-list-status'

function requireActivityMarks(runtime: { requireStore: () => RuntimeStore }) {
  const registry = activityMarkRegistryForStore(runtime.requireStore())
  if (!registry) {
    throw new Error('runtime_unavailable')
  }
  return registry
}

/**
 * The window applies a phone's read or clear with its full rules (notifications, turn checks). With no window,
 * read and clear still land in the host's marks; unread needs the window's turn record and keeps failing.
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
  runtime: Parameters<typeof requireActivityMarks>[0] & {
    applyAgentPaneActivity: (change: AgentPaneActivityChange) => Promise<void>
  },
  change: AgentPaneActivityChange,
  fallback: () => ActivityMarkPatch | null
): Promise<void> {
  try {
    await runtime.applyAgentPaneActivity(change)
  } catch (error) {
    const patch = error instanceof Error && WINDOWLESS_ERRORS.has(error.message) ? fallback() : null
    if (!patch) {
      throw error
    }
    requireActivityMarks(runtime).apply(patch)
  }
}

// Desktop Agents-list read and clear for paired clients; the next worktree.ps already reflects them.
export const AGENT_ACTIVITY_METHODS = [
  defineMethod({
    name: 'agentActivity.setRead',
    permission: 'workspace',
    params: AgentActivitySetReadParams,
    handler: async (params, { runtime }) => {
      const change = {
        kind: params.read ? ('read' as const) : ('unread' as const),
        paneKeys: params.paneKeys,
        ...(params.read && params.upToTimestamp !== undefined
          ? { upToTimestamp: params.upToTimestamp }
          : {})
      }
      await applyOrMarkWithoutWindow(runtime, change, () =>
        // Read up to the turn the phone showed; the host clamps to its own clock either way.
        params.read
          ? {
              acknowledgedAgentsByPaneKey: Object.fromEntries(
                params.paneKeys.map((key) => [key, params.upToTimestamp ?? Date.now()])
              )
            }
          : null
      )
      return { applied: true }
    }
  }),
  defineMethod({
    name: 'agentActivity.clear',
    permission: 'workspace',
    params: AgentActivityClearParams,
    handler: async (params, { runtime }) => {
      await applyOrMarkWithoutWindow(runtime, { kind: 'clear', paneKeys: params.paneKeys }, () => ({
        activityClearedAtByPaneKey: Object.fromEntries(
          params.paneKeys.map((key) => [key, Date.now()])
        )
      }))
      return { applied: true }
    }
  }),
  // Every device's Activity marks live on the host that runs the agents; devices send per-key changes.
  defineMethod({
    name: AGENT_ACTIVITY_MARK_METHOD,
    permission: 'workspace',
    params: AgentActivityMarkParams,
    handler: (params, { runtime }) => requireActivityMarks(runtime).apply(params.patch)
  }),
  defineMethod({
    name: AGENT_ACTIVITY_MARKS_METHOD,
    permission: 'workspace',
    params: AgentActivityMarksParams,
    handler: (params, { runtime }): AgentActivityMarksResult =>
      requireActivityMarks(runtime).readSince(params.epoch, params.sinceRevision)
  }),
  // Paired desktops nest this host's workers by these; their own graph reply knows only their own Dispatches.
  defineMethod({
    name: AGENT_ACTIVITY_ORCHESTRATION_METHOD,
    permission: 'workspace',
    params: AgentActivityOrchestrationParams,
    handler: async (params, { runtime }): Promise<AgentActivityOrchestrationResult> =>
      runtime.readAgentOrchestrationSince(params.sinceRevision)
  })
]
