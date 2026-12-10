import type { SessionRelevantField } from './workspace-session'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { withoutRedundantGlobalFields } from '../../../../../shared/workspace-session/workspace-session-host-field-ownership'
import type { WorkspaceSessionPatch } from '../../../../../shared/workspace-session/workspace-session-state-types'
import {
  buildHostSessionRouting,
  type HostPersistenceState,
  type SessionApi
} from './workspace-session-host-persistence'
import {
  isEmptyEntriesPatch,
  sendHostEntries,
  type CarriedRelayStatus
} from './workspace-session-host-entries-write'
import { settleSessionWrites, type SessionWriteOutcome } from './desktop-relay-write-plan'
import type {
  AcknowledgedWorkspaceSessionEntries,
  WorkspaceSessionEntriesDiff,
  WorkspaceSessionFieldEntries
} from './workspace-session-acknowledged-entries'
import { isWorkspaceSessionRecord } from '../../../../../shared/workspace-session/workspace-session-host-records'
import { isEmptyContainerHost } from './workspace-session-keyed-terminal-presence'
import type { WorkspaceSessionKeyedWrite } from './workspace-session-keyed-write'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { recordLayoutFallback } from '../../../../../shared/workspace-layout/layout-fallback-counters'
import type { WindowViewRecord } from '../../../../../shared/workspace-layout/persistence/window-view-record'
import {
  hasWindowLayoutCopy,
  keyedEntriesWithMainOwnedView,
  mainOwnsLayoutOf
} from './main-owned-session-saves'
import { routingTeammateViews } from './workspace-session-view-routing'
import {
  completeSecondarySelectionFields,
  isSkippedMainOwnedPartition
} from './secondary-window-session-patch'
import { routeKeyedWriteByHost } from './workspace-session-keyed-host-routing'
import { verifyKeyedSessionWriteOracle } from './workspace-session-keyed-write-oracle'

const declineKeyedWrite = (): null => {
  recordLayoutFallback('renderer_save.keyed_write_declined')
  return null
}

export function patchWorkspaceSessionEntriesByHost(
  api: SessionApi,
  fields: readonly SessionRelevantField[],
  build: () => WorkspaceSessionKeyedWrite | null,
  state: HostPersistenceState,
  acknowledged: AcknowledgedWorkspaceSessionEntries
): Promise<SessionWriteOutcome | void> | null {
  const { patchEntries } = api
  if (!patchEntries) {
    return declineKeyedWrite()
  }
  const routing = buildHostSessionRouting(state, true)
  const hostIdByWorktreeId = routingTeammateViews(routing.hostIdByWorktreeId)
  const hostIds = ORCA_LAYOUT_OWNER_IS_MAIN ? null : acknowledged.settledHosts(routing, fields)
  if (!ORCA_LAYOUT_OWNER_IS_MAIN && !hostIds) {
    return declineKeyedWrite()
  }
  const built = build()
  if (!built) {
    return declineKeyedWrite()
  }
  const routed = routeKeyedWriteByHost({
    built,
    fields,
    state,
    routing,
    hostIdByWorktreeId,
    acknowledged,
    settledHostIds: hostIds
  })
  if (!routed) {
    return declineKeyedWrite()
  }
  const {
    entriesByHost,
    removalsByHost,
    fieldsByHost,
    touchedHosts,
    hostInputs,
    sawSkippedMainOwned
  } = routed

  if (ORCA_LAYOUT_OWNER_IS_MAIN) {
    if (touchedHosts.size === 0 && sawSkippedMainOwned) {
      return Promise.resolve(undefined)
    }
    if (
      !acknowledged.areTouchedHostsSettled({
        routing,
        inputs: fields,
        touchedHosts,
        hostInputs,
        entriesByHost,
        removalsByHost,
        fieldsByHost,
        isSkippedHost: isSkippedMainOwnedPartition
      })
    ) {
      return declineKeyedWrite()
    }
  }

  const globalFields = built.fields
  const hasGlobals = Boolean(globalFields && Object.keys(globalFields).length > 0)

  // Under main-owned layout, `local` carries global focus/history/close-intent fields once (matching
  // `withoutNonLocalMainOwnedGlobals` in the whole path). Switch-off never enters keyed globals.
  const nonLocalGlobals: WorkspaceSessionPatch | undefined =
    hasGlobals && !ORCA_LAYOUT_OWNER_IS_MAIN
      ? withoutRedundantGlobalFields(globalFields!, globalFields!)
      : undefined

  // Switch-on skips untouched partitions entirely; switch-off preserves empty saves for unchanged-save handling.
  const targetHosts: ExecutionHostId[] = ORCA_LAYOUT_OWNER_IS_MAIN
    ? [...touchedHosts]
    : hasGlobals && entriesByHost.size === 0 && removalsByHost.size === 0
      ? [LOCAL_EXECUTION_HOST_ID]
      : [...hostIds!]

  const diffs: [ExecutionHostId, WorkspaceSessionEntriesDiff][] = []
  for (const hostId of targetHosts) {
    if (ORCA_LAYOUT_OWNER_IS_MAIN && mainOwnsLayoutOf(hostId) && !hasWindowLayoutCopy(hostId)) {
      return declineKeyedWrite()
    }
    if (
      ORCA_LAYOUT_OWNER_IS_MAIN &&
      emptiesNonContainerHostField(
        state,
        acknowledged,
        hostId,
        entriesByHost.get(hostId),
        removalsByHost.get(hostId)
      )
    ) {
      return declineKeyedWrite()
    }
    const baseGlobals =
      hostId === LOCAL_EXECUTION_HOST_ID
        ? globalFields
        : nonLocalGlobals && Object.keys(nonLocalGlobals).length > 0
          ? nonLocalGlobals
          : undefined
    const perHostFields = fieldsByHost.get(hostId)
    const hostGlobals =
      baseGlobals && perHostFields
        ? { ...baseGlobals, ...perHostFields }
        : (perHostFields ?? baseGlobals)
    const diff = acknowledged.diffEntries(
      hostId,
      entriesByHost.get(hostId) ?? {},
      removalsByHost.get(hostId),
      hostGlobals
    )
    if (!diff) {
      return declineKeyedWrite()
    }
    if (hostId === LOCAL_EXECUTION_HOST_ID && ORCA_LAYOUT_OWNER_IS_MAIN) {
      completeSecondarySelectionFields(diff.patch, state)
    }
    diffs.push([hostId, diff])
  }

  if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
    verifyKeyedSessionWriteOracle(state, fields, acknowledged, routing, diffs)
  }

  type PreparedKeyedWrite = {
    hostId: ExecutionHostId
    diff: WorkspaceSessionEntriesDiff
    view?: WindowViewRecord
    hadChanges: boolean
  }
  const prepared: PreparedKeyedWrite[] = []
  for (const [hostId, diff] of diffs) {
    if (ORCA_LAYOUT_OWNER_IS_MAIN) {
      if (isEmptyEntriesPatch(diff.patch)) {
        diff.acknowledge()
        continue
      }
      const mapped = keyedEntriesWithMainOwnedView(hostId, diff.patch, {
        hasResentKeys: diff.hasResentKeys
      })
      if (!mapped) {
        return declineKeyedWrite()
      }
      if (isEmptyEntriesPatch(mapped.patch) && !mapped.view) {
        diff.acknowledge()
        continue
      }
      prepared.push({
        hostId,
        diff: { ...diff, patch: mapped.patch },
        view: mapped.view,
        hadChanges: !isEmptyEntriesPatch(diff.patch) || Boolean(mapped.view)
      })
      continue
    }
    prepared.push({
      hostId,
      diff,
      hadChanges: !isEmptyEntriesPatch(diff.patch)
    })
  }
  if (prepared.length === 0) {
    return Promise.resolve(undefined)
  }
  let skipped = false
  const writes: Promise<CarriedRelayStatus | void>[] = prepared.map(
    ({ hostId, diff, view, hadChanges }) =>
      sendHostEntries(patchEntries, diff, hostId, acknowledged, undefined, view, () => {
        skipped ||= hadChanges
      })
  )
  return settleSessionWrites(writes, null).then(() =>
    skipped ? { pendingFields: fields } : undefined
  )
}

/** True when a non-empty-container host would lose its last entry of a field (whole split omits it; #23914). */
function emptiesNonContainerHostField(
  state: HostPersistenceState,
  acknowledged: AcknowledgedWorkspaceSessionEntries,
  hostId: ExecutionHostId,
  hostEntries: WorkspaceSessionFieldEntries | undefined,
  hostRemovals: Record<string, string[]> | undefined
): boolean {
  if (!hostRemovals || isEmptyContainerHost(state, hostId)) {
    return false
  }
  for (const [field, removeKeys] of Object.entries(hostRemovals)) {
    const prev = acknowledged.acknowledgedField(hostId, field)
    if (!isWorkspaceSessionRecord(prev)) {
      continue
    }
    const setEntries = hostEntries?.[field]
    if (setEntries && Object.keys(setEntries).length > 0) {
      continue
    }
    const removeSet = new Set(removeKeys)
    if (!Object.keys(prev).some((key) => !removeSet.has(key))) {
      return true
    }
  }
  return false
}
