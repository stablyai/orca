import {
  decodeSavedLocalTerminalIds,
  decodeSavedLocalAutomationRun
} from '../../restoring-sessions/saved-local-terminal-ids'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import {
  normalizeProjectHostSetupRows,
  normalizeProjectRows
} from '#shared/project/catalog/project-catalog-row-normalization'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { parseWorkspaceSessionSalvaging } from '#shared/workspace-session/workspace-session-salvage'
import { dedupeWorkspaceSessionBrowserWorkspaces } from '#shared/workspace-session/workspace-session-browser-dedupe'
import { backfillAutomationRunNumbers } from '#shared/automations/history/automation-run-retention'
import {
  pruneAutomationHistory,
  type AutomationRunArchive
} from '#shared/automations/history/automation-weekly-usage'
import {
  markLoadedAutomationRunsMalformed,
  markLoadedAutomationRunsUnchanged
} from '../automation-state/automation-runs-change-tracker'
import { repairAnsweredTogetherRun } from '#shared/automations/history/automation-run-answered-together'
import { withoutTeammateWorkspaces } from '../../window-session-write'
import {
  parseWorkspaceSessionsByHostId,
  workspaceSessionSalvageLogDetails
} from '../workspace-sessions/workspace-session-partitions'

export function normalizeLoadedLocalSession(
  parsed: PersistedState,
  defaults: PersistedState,
  markNeedsSave: () => void
): WorkspaceSessionState {
  if (parsed.workspaceSession === undefined) {
    return defaults.workspaceSession
  }
  const result = parseWorkspaceSessionSalvaging(parsed.workspaceSession)
  if (!result.ok) {
    console.error('[persistence] Corrupt workspace session, using defaults:', result.error)
    return defaults.workspaceSession
  }
  if (result.droppedCount > 0) {
    console.warn(
      '[persistence] Salvaged workspace session; dropped corrupt entries:',
      workspaceSessionSalvageLogDetails(result)
    )
    // Persist salvaged state so corrupt entries do not recur on every launch.
    markNeedsSave()
  }
  const decoded = decodeSavedLocalTerminalIds(result.value)
  // Older builds could save a viewed teammate's workspace here; it is dropped once and saved clean.
  const session = dedupeWorkspaceSessionBrowserWorkspaces(withoutTeammateWorkspaces(decoded))
  if (session !== result.value) {
    markNeedsSave()
  }
  return { ...defaults.workspaceSession, ...session }
}

export function normalizeLoadedHostSessions(
  parsed: PersistedState,
  defaults: PersistedState,
  localSession: WorkspaceSessionState,
  markNeedsSave: () => void
): PersistedState['workspaceSessionsByHostId'] {
  const { partitions, repaired } = parseWorkspaceSessionsByHostId(
    parsed.workspaceSessionsByHostId,
    defaults.workspaceSession,
    localSession
  )
  if (repaired) {
    markNeedsSave()
  }
  return partitions
}

function validArchive(row: AutomationRunArchive): boolean {
  return (
    typeof row?.automationId === 'string' &&
    Number.isSafeInteger(row.lastRunNumberBeforeWindow) &&
    row.lastRunNumberBeforeWindow >= 0 &&
    Array.isArray(row.days) &&
    row.days.length <= 7 &&
    row.days.every((day) =>
      [
        day?.start,
        day?.lastRunNumber,
        day?.runs,
        day?.modelStarts,
        day?.unknownModelStarts,
        day?.totalTokens,
        day?.unknownTokenRuns
      ].every((n) => Number.isSafeInteger(n) && n >= 0)
    )
  )
}

export function normalizeLoadedAutomationRuns(
  parsed: PersistedState,
  markNeedsSave: () => void
): Pick<PersistedState, 'automationRuns' | 'automationRunArchives'> {
  const automationsMalformed =
    parsed.automations !== undefined && !Array.isArray(parsed.automations)
  if (!Array.isArray(parsed.automationRuns)) {
    const empty: PersistedState['automationRuns'] = []
    if (parsed.automationRuns !== undefined || automationsMalformed) {
      markLoadedAutomationRunsMalformed(empty)
    }
    return { automationRuns: empty }
  }
  const saved = parsed.automationRunArchives
  const archives = Array.isArray(saved) ? saved.filter(validArchive) : undefined
  if (saved !== undefined && (!archives || archives.length !== saved.length)) {
    markNeedsSave()
  }
  const { automationRuns: runs, automationRunArchives } = pruneAutomationHistory(
    backfillAutomationRunNumbers(parsed.automationRuns),
    archives,
    Date.now()
  )
  let changed = runs.length !== parsed.automationRuns.length
  if (!changed) {
    for (let i = 0; i < runs.length; i++) {
      if (runs[i] !== parsed.automationRuns[i]) {
        changed = true
        break
      }
    }
  }
  const decoded = runs.map((run) => {
    const next = repairAnsweredTogetherRun(decodeSavedLocalAutomationRun(run))
    if (next !== run) {
      changed = true
    }
    return next
  })
  const result = changed ? decoded : parsed.automationRuns
  if (automationsMalformed) {
    markLoadedAutomationRunsMalformed(result)
  }
  // Persist pruning/repair even when no unrelated save follows startup.
  if (changed) {
    markNeedsSave()
  } else {
    markLoadedAutomationRunsUnchanged(result)
  }
  return { automationRuns: result, ...(automationRunArchives ? { automationRunArchives } : {}) }
}

/** Repair untrusted catalog fields and persist them before republishing to paired clients. */
export function normalizeLoadedProjectCatalog(
  parsed: Partial<Pick<PersistedState, 'projects' | 'projectHostSetups'>>,
  markNeedsSave: () => void
): Pick<PersistedState, 'projects' | 'projectHostSetups'> {
  const projects = normalizeProjectRows(parsed.projects ?? [])
  const projectHostSetups = normalizeProjectHostSetupRows(parsed.projectHostSetups ?? [])
  if (projects !== parsed.projects || projectHostSetups !== parsed.projectHostSetups) {
    markNeedsSave()
  }
  return { projects, projectHostSetups }
}
