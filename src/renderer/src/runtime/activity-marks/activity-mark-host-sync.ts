// Activity marks for agents that run on a paired host (a web client's host, a remote runtime) live on that host,
// so every device sees the same read / clear / unread. This window sends its per-key changes for those panes to
// their host and folds the host's changes back in, translating between the host's and this client's pane keys.
import { useAppStore } from '@/store'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { readCachedRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { AppState } from '@/store/types'
import {
  ACTIVITY_MARK_FIELDS,
  diffActivityMarks,
  isActivityMarkPatchEmpty,
  type ActivityMarkPatch,
  type ActivityMarks
} from '../../../../shared/agent-status/activity-marks/activity-mark-patch'
import {
  AGENT_ACTIVITY_MARK_MAX_KEYS,
  AGENT_ACTIVITY_MARK_METHOD
} from '../../../../shared/rpc-contract/agent-activity/agent-activity-marks-params'
import { AGENT_ACTIVITY_MARKS_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/activity-marks-runtime-capabilities'
import { toHostSessionPaneKey } from '../../../../shared/workspace-layout/terminal-surface-id'

// Auto-acks land in bursts as focus moves; one send per host covers the burst.
const SEND_DEBOUNCE_MS = 100

/** What this window last sent or received for each mark, so a received change is never sent back. */
let synced: ActivityMarks | null = null
const pendingByHost = new Map<string, ActivityMarkPatch>()
let sendTimer: ReturnType<typeof setTimeout> | null = null

export function readStoreActivityMarks(state: AppState): ActivityMarks {
  return {
    acknowledgedAgentsByPaneKey: state.acknowledgedAgentsByPaneKey,
    activityClearedAtByPaneKey: state.activityClearedAtByPaneKey,
    manuallyUnreadTurnsByPaneKey: state.manuallyUnreadTurnsByPaneKey
  }
}

/** The paired host that runs this pane, if any; panes of this computer (and SSH panes it runs) have none. */
function hostOfPane(state: AppState, paneKey: string): string | null {
  const connectionId = state.agentStatusByPaneKey.get(paneKey)?.connectionId
  return connectionId && readRuntimeStatuses().has(connectionId) ? connectionId : null
}

export function hostSupportsActivityMarks(environmentId: string): boolean {
  return (
    readCachedRuntimeEnvironmentCapability(
      environmentId,
      AGENT_ACTIVITY_MARKS_RUNTIME_CAPABILITY
    ) !== false
  )
}

function route(changes: ActivityMarkPatch, state: AppState): void {
  for (const field of ACTIVITY_MARK_FIELDS) {
    for (const [paneKey, value] of Object.entries(changes[field] ?? {})) {
      // A mark dropped with its pane (tab closed here) is this window's cleanup, never a host's unread: such
      // a pane has no status left, so it has no host either and is skipped.
      const host = hostOfPane(state, paneKey)
      if (!host) {
        continue
      }
      let patch = pendingByHost.get(host)
      if (!patch) {
        patch = {}
        pendingByHost.set(host, patch)
      }
      ;(patch[field] ??= {})[toHostSessionPaneKey(paneKey)] = value
    }
  }
  if (pendingByHost.size > 0 && sendTimer === null) {
    sendTimer = setTimeout(flush, SEND_DEBOUNCE_MS)
  }
}

function chunks(patch: ActivityMarkPatch): ActivityMarkPatch[] {
  const parts: ActivityMarkPatch[] = []
  let part: ActivityMarkPatch = {}
  let size = 0
  for (const field of ACTIVITY_MARK_FIELDS) {
    for (const [key, value] of Object.entries(patch[field] ?? {})) {
      if (size === AGENT_ACTIVITY_MARK_MAX_KEYS) {
        parts.push(part)
        part = {}
        size = 0
      }
      ;(part[field] ??= {})[key] = value
      size += 1
    }
  }
  if (size > 0) {
    parts.push(part)
  }
  return parts
}

function flush(): void {
  sendTimer = null
  const batches = [...pendingByHost]
  pendingByHost.clear()
  for (const [environmentId, patch] of batches) {
    if (!hostSupportsActivityMarks(environmentId)) {
      continue
    }
    for (const part of chunks(patch)) {
      callRuntimeRpc(
        { kind: 'environment', environmentId },
        AGENT_ACTIVITY_MARK_METHOD,
        { patch: part },
        { suppressFeatureInteraction: true, background: true }
      ).catch((error: unknown) => {
        // An older host keeps its marks as before; anything else is retried by the next change or read.
        if (!(error instanceof RuntimeRpcCallError && error.code === 'method_not_found')) {
          console.warn('[activity-marks] sending marks to the host failed', error)
        }
      })
    }
  }
}

/**
 * Folds a host's marks, already in this client's pane keys, into the store. They are recorded as synced first,
 * so the store change they cause is not sent back; on a desktop the persisted writer keeps a local copy.
 */
export function applyReceivedActivityMarks(patch: ActivityMarkPatch): void {
  if (isActivityMarkPatchEmpty(patch)) {
    return
  }
  const state = useAppStore.getState()
  const next = applyExact(readStoreActivityMarks(state), patch)
  synced = synced ? applyExact(synced, patch) : next
  useAppStore.setState(next)
}

function applyExact(marks: ActivityMarks, patch: ActivityMarkPatch): ActivityMarks {
  const next = { ...marks }
  for (const field of ACTIVITY_MARK_FIELDS) {
    const changes = patch[field]
    if (!changes || Object.keys(changes).length === 0) {
      continue
    }
    const record = { ...next[field] }
    for (const [key, value] of Object.entries(changes)) {
      if (value === null) {
        delete record[key]
      } else {
        record[key] = value
      }
    }
    next[field] = record
  }
  return next
}

/** Starts sending this window's mark changes for hosted panes to their hosts; returns the stop. */
export function startActivityMarkHostSync(): () => void {
  synced = readStoreActivityMarks(useAppStore.getState())
  const stop = useAppStore.subscribe((state) => {
    const current = readStoreActivityMarks(state)
    if (synced && ACTIVITY_MARK_FIELDS.every((field) => current[field] === synced?.[field])) {
      return
    }
    const changes = synced ? diffActivityMarks(synced, current) : {}
    synced = current
    if (!isActivityMarkPatchEmpty(changes)) {
      route(changes, state)
    }
  })
  return () => {
    stop()
    synced = null
    pendingByHost.clear()
    if (sendTimer !== null) {
      clearTimeout(sendTimer)
      sendTimer = null
    }
  }
}
