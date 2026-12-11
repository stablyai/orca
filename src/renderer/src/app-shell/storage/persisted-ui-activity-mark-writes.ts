// Activity marks leave the persisted UI writer per key, never as whole maps: the host applies other devices'
// changes to the same maps, and a whole-map write would undo the ones this window hasn't seen yet.
import type { PersistedUIState } from '../../../../shared/orca-profiles/persisted-ui-state-types'
import {
  ACTIVITY_MARK_EVICT_TO,
  ACTIVITY_MARK_FIELDS,
  diffActivityMarks,
  isActivityMarkPatchEmpty,
  type ActivityMarkPatch,
  type ActivityMarks
} from '../../../../shared/agent-status/activity-marks/activity-mark-patch'
import type { PersistedUIWriteBaseline } from '../../store/slices/ui/persisted-ui-write-baseline'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { livePaneKeysToRetain } from '@/store/slices/ui/hydrate-chat-read-marks'
import { getStructuredAgentSessionTabsByPaneKey } from '@/components/native-chat/session/status/structured-agent-session-tabs'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { noteActivityMarkPatchInFlight } from '@/store/slices/ui/activity-mark-write-rebase'
import { readActiveWebEnvironmentOrNull as requireActiveEnvironmentOrNull } from '@/web/runtime/client/web-runtime-session-bridge'
import { readCachedRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { AGENT_ACTIVITY_MARKS_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/activity-marks-runtime-capabilities'

/** Sends a desktop window's UI changes: the marks as a per-key patch, everything else as before. */
export function sendDesktopPersistedUIUpdates(
  updates: Partial<PersistedUIState>,
  baseline: PersistedUIWriteBaseline | null
): Promise<void> {
  const send = window.api.ui.setWithAck ?? window.api.ui.set
  const patchMarks = window.api.ui.patchActivityMarks
  const hasMarks = ACTIVITY_MARK_FIELDS.some((field) => updates[field] !== undefined)
  if (!hasMarks || !patchMarks || !baseline) {
    return send(updates)
  }
  const previous: Partial<ActivityMarks> = {}
  const next: Partial<ActivityMarks> = {}
  const rest: Partial<PersistedUIState> = { ...updates }
  for (const field of ACTIVITY_MARK_FIELDS) {
    const value = updates[field]
    delete rest[field]
    if (value !== undefined) {
      previous[field] = baseline[field]
      next[field] = value
    }
  }
  const state = useAppStore.getState()
  const patch = withoutHeldPaneDeletions(diffActivityMarks(previous, next), state)
  const writes: Promise<void>[] = []
  if (Object.keys(rest).length > 0) {
    writes.push(send(rest))
  }
  if (!isActivityMarkPatchEmpty(patch)) {
    const release = noteActivityMarkPatchInFlight(patch)
    writes.push(
      patchMarks.call(window.api.ui, patch, livePaneKeysNearCap(next, state)).finally(release)
    )
  }
  return Promise.all(writes).then(() => undefined)
}

/**
 * A pane that lost its status but is still open (a transient PTY loss, a dismissed status) drops its marks here
 * only; every device's marks for it must outlive that. A closed pane's marks go, so the host doesn't keep them all.
 * Unread and undo delete marks of panes that still have a status.
 */
function withoutHeldPaneDeletions(patch: ActivityMarkPatch, state: AppState): ActivityMarkPatch {
  const statuses = state.agentStatusByPaneKey
  const kept: ActivityMarkPatch = {}
  for (const field of ACTIVITY_MARK_FIELDS) {
    const changes = patch[field]
    if (!changes) {
      continue
    }
    const record: Record<string, number | null> = {}
    for (const [key, value] of Object.entries(changes)) {
      if (value !== null || statuses.has(key) || !isPaneOpen(state, key)) {
        record[key] = value
      }
    }
    kept[field] = record
  }
  return kept
}

function isPaneOpen(state: AppState, paneKey: string): boolean {
  const pane = parsePaneKey(paneKey)
  if (pane) {
    return state.terminalLayoutsByTabId[pane.tabId] !== undefined
  }
  return getStructuredAgentSessionTabsByPaneKey(state.unifiedTabsByWorktree).has(paneKey)
}

/** Near the host's cap, the panes open here, which its eviction must keep. */
function livePaneKeysNearCap(next: Partial<ActivityMarks>, state: AppState): string[] | undefined {
  const nearCap = ACTIVITY_MARK_FIELDS.some(
    (field) => Object.keys(next[field] ?? {}).length >= ACTIVITY_MARK_EVICT_TO
  )
  return nearCap ? Object.keys(livePaneKeysToRetain(state) ?? {}) : undefined
}

/**
 * Whether a web client's host keeps its read marks itself (activity-mark-host-sync), so ui.set must not resend
 * them; null until its capabilities are known, when they are neither sent whole nor taken as delivered.
 */
export function webHostOwnsActivityMarks(): boolean | null {
  const environmentId = requireActiveEnvironmentOrNull()?.id
  return environmentId === undefined
    ? false
    : readCachedRuntimeEnvironmentCapability(environmentId, AGENT_ACTIVITY_MARKS_RUNTIME_CAPABILITY)
}
