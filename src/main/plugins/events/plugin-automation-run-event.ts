import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import {
  automationRunFinishedPayloadSchema,
  type PluginAutomationRunFinishedPayload
} from '../../../shared/plugins/events/plugin-events'
import { PLUGIN_HOST_ID_MAX_LENGTH } from '../../../shared/plugins/workers/plugin-host-api-workspace-methods'
import { parseWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { AutomationRunFinishedNotice } from '../../automations/run-history/run-writer'
import {
  worktreeHostIdentity,
  type WorktreeMetaIdentitySource
} from '../../persistence/worktree-meta-host-identity'
import { toWireWorkspaceId } from '../../runtime/session-tabs/person/person-workspace-target'
import {
  pluginAgentSessionId,
  pluginListedWorkspaceId,
  type PluginAgentStatusRow
} from '../workers/host-api/plugin-workspace-projection'

function finishedStatus(
  status: AutomationRun['status']
): PluginAutomationRunFinishedPayload['status'] | null {
  switch (status) {
    case 'completed':
    case 'skipped_precheck':
    case 'skipped_missed':
    case 'skipped_unavailable':
    case 'skipped_needs_interactive_auth':
    case 'dispatch_failed':
      return status
    default:
      return null
  }
}

function finiteTimestamp(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function projectedStartedAt(
  run: AutomationRun,
  status: PluginAutomationRunFinishedPayload['status']
): number | null {
  if (
    (status === 'skipped_missed' ||
      status === 'skipped_unavailable' ||
      status === 'skipped_needs_interactive_auth') &&
    run.launchedAt === undefined &&
    run.dispatchedAt === null
  ) {
    return null
  }
  if (status === 'skipped_precheck') {
    return finiteTimestamp(run.precheckResult?.startedAt) ?? finiteTimestamp(run.startedAt)
  }
  return finiteTimestamp(run.startedAt)
}

function projectedWorkspaceId(
  run: AutomationRun,
  store: WorktreeMetaIdentitySource | null | undefined
): string | undefined {
  if (!run.workspaceId) {
    return undefined
  }
  const wireId = toWireWorkspaceId(run.workspaceId)
  if (parseWorkspaceKey(wireId)?.type === 'folder') {
    return pluginListedWorkspaceId({ id: wireId })
  }
  const { identityKey } = worktreeHostIdentity(store, wireId, run.runContext?.hostId)
  return pluginListedWorkspaceId({ id: wireId, identityKey })
}

function projectedSessionId(
  run: AutomationRun,
  agentStatuses:
    | (() => readonly Pick<PluginAgentStatusRow, 'paneKey' | 'providerSession'>[])
    | undefined
): string | undefined {
  if (run.sessionKind === 'chat') {
    return pluginAgentSessionId(run.chatSessionId ? { id: run.chatSessionId } : null)
  }
  const matched = run.terminalPaneKey
    ? agentStatuses?.().find((row) => row.paneKey === run.terminalPaneKey)
    : undefined
  return (
    pluginAgentSessionId(matched?.providerSession) ??
    pluginAgentSessionId(run.usage?.providerSessionId ? { id: run.usage.providerSessionId } : null)
  )
}

export function projectPluginAutomationRunFinishedPayload(
  event: AutomationRunFinishedNotice,
  deps: {
    store?: WorktreeMetaIdentitySource | null
    agentStatuses?: () => readonly Pick<PluginAgentStatusRow, 'paneKey' | 'providerSession'>[]
  } = {}
): PluginAutomationRunFinishedPayload | null {
  const { run } = event
  const status = finishedStatus(run.status)
  if (
    !status ||
    run.automationId.length === 0 ||
    run.automationId.length > PLUGIN_HOST_ID_MAX_LENGTH ||
    run.id.length === 0 ||
    run.id.length > PLUGIN_HOST_ID_MAX_LENGTH ||
    !Number.isFinite(event.finishedAt) ||
    event.finishedAt <= 0
  ) {
    return null
  }
  const workspaceId = projectedWorkspaceId(run, deps.store)
  const sessionId = projectedSessionId(run, deps.agentStatuses)
  const parsed = automationRunFinishedPayloadSchema.safeParse({
    automationId: run.automationId,
    runId: run.id,
    trigger: run.trigger,
    status,
    scheduledFor: finiteTimestamp(event.scheduledFor),
    startedAt: projectedStartedAt(run, status),
    finishedAt: event.finishedAt,
    ...(workspaceId ? { workspaceId } : {}),
    ...(sessionId ? { sessionId } : {})
  })
  return parsed.success ? parsed.data : null
}
