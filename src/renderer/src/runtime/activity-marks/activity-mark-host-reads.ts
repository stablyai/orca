// Reads a paired host's Activity marks: everything on connect, then only what changed since the revision this
// window holds, on each activityMarksChanged. Keys come back in the host's terms and are mapped to this client's.
import { useAppStore } from '@/store'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import {
  ACTIVITY_MARK_FIELDS,
  type ActivityMarkPatch
} from '../../../../shared/agent-status/activity-marks/activity-mark-patch'
import {
  AGENT_ACTIVITY_MARKS_METHOD,
  type AgentActivityMarksResult
} from '../../../../shared/rpc-contract/agent-activity/agent-activity-marks-params'
import { chatPaneKeySessionId } from '../../../../shared/agent-session/view/chat-pane-address'
import { makePaneKey, parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import {
  isWebTerminalSurfaceTabId,
  toWebTerminalSurfaceTabId
} from '../../../../shared/workspace-layout/terminal-surface-id'
import {
  applyReceivedActivityMarks,
  hasQueuedActivityMark,
  hostSupportsActivityMarks
} from './activity-mark-host-sync'

type HostRead = {
  reading: boolean
  queued: boolean
  epoch: string | null
  revision: number | null
  /** The connection the revision was read on; a reconnect reads everything again. */
  revisionAt: number | null
  unsupportedAt: number | null
  /** This client's keys the host last reported, per field, so a full read can drop the ones it no longer has. */
  received: Set<string>
  retryTimer: ReturnType<typeof setTimeout> | null
}

const RETRY_DELAYS_MS = [1_000, 4_000]
const CHANGE_DEBOUNCE_MS = 250
const MAX_PANE_KEY_LENGTH = 512
const reads = new Map<string, HostRead>()
const changeTimers = new Map<string, ReturnType<typeof setTimeout>>()

/** A host's pane key as this client names it: a host terminal is mirrored here under a web-terminal tab. */
export function toClientPaneKey(hostPaneKey: string): string {
  if (chatPaneKeySessionId(hostPaneKey) !== null) {
    return hostPaneKey
  }
  const pane = parsePaneKey(hostPaneKey)
  if (!pane || isWebTerminalSurfaceTabId(pane.tabId)) {
    return hostPaneKey
  }
  return makePaneKey(toWebTerminalSurfaceTabId(pane.tabId), pane.leafId)
}

/** The host announced a mark change: read once its burst settles. */
export function noteRemoteActivityMarksChanged(environmentId: string): void {
  clearTimeout(changeTimers.get(environmentId))
  changeTimers.set(
    environmentId,
    setTimeout(() => {
      changeTimers.delete(environmentId)
      readHostActivityMarks(environmentId)
    }, CHANGE_DEBOUNCE_MS)
  )
}

/** Reads one host's marks, coalescing overlaps; a host without the method waits for a new connection. */
export function readHostActivityMarks(environmentId: string): void {
  let read = reads.get(environmentId)
  if (!read) {
    read = {
      reading: false,
      queued: false,
      epoch: null,
      revision: null,
      revisionAt: null,
      unsupportedAt: null,
      received: new Set(),
      retryTimer: null
    }
    reads.set(environmentId, read)
  }
  const generation = getRuntimeEnvironmentConnectionGeneration(environmentId)
  if (read.unsupportedAt !== null && read.unsupportedAt === generation) {
    return
  }
  read.unsupportedAt = null
  if (!hostSupportsActivityMarks(environmentId)) {
    return
  }
  if (read.reading) {
    read.queued = true
    return
  }
  if (read.retryTimer) {
    clearTimeout(read.retryTimer)
    read.retryTimer = null
  }
  void readHost(environmentId, read, 0)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The host's marks in this client's keys; malformed entries are dropped. */
function toClientPatch(raw: unknown): ActivityMarkPatch {
  const patch: ActivityMarkPatch = {}
  if (!isRecord(raw)) {
    return patch
  }
  for (const field of ACTIVITY_MARK_FIELDS) {
    const changes = raw[field]
    if (!isRecord(changes)) {
      continue
    }
    for (const [hostKey, value] of Object.entries(changes)) {
      if (
        hostKey.length <= MAX_PANE_KEY_LENGTH &&
        (value === null || (typeof value === 'number' && Number.isFinite(value) && value > 0))
      ) {
        ;(patch[field] ??= {})[toClientPaneKey(hostKey)] = value
      }
    }
  }
  return patch
}

function applyResult(
  environmentId: string,
  read: HostRead,
  result: AgentActivityMarksResult,
  generation: number
): void {
  read.epoch = result.epoch
  read.revision = result.revision
  read.revisionAt = generation
  if ('unchanged' in result) {
    return
  }
  const patch = toClientPatch(result.marks)
  const reported = new Set<string>()
  for (const field of ACTIVITY_MARK_FIELDS) {
    for (const [key, value] of Object.entries(patch[field] ?? {})) {
      const id = `${field}\u0000${key}`
      if (value === null) {
        read.received.delete(id)
      } else {
        reported.add(id)
      }
    }
  }
  if (result.reset) {
    // A full read lists every mark the host has; ones this client got from it before and that are gone now go too.
    for (const id of read.received) {
      if (!reported.has(id)) {
        const split = id.indexOf('\u0000')
        const field = ACTIVITY_MARK_FIELDS.find((candidate) => candidate === id.slice(0, split))
        if (field) {
          ;(patch[field] ??= {})[id.slice(split + 1)] = null
        }
      }
    }
    // Marks restored from this device's last run that belong to the host's panes are answered by this read too,
    // so an undo made elsewhere while this device was closed lands. Changes still queued for the host stay.
    const state = useAppStore.getState()
    for (const field of ACTIVITY_MARK_FIELDS) {
      for (const key of Object.keys(state[field])) {
        if (
          !reported.has(`${field}\u0000${key}`) &&
          state.agentStatusByPaneKey.get(key)?.connectionId === environmentId &&
          !hasQueuedActivityMark(environmentId, field, key)
        ) {
          ;(patch[field] ??= {})[key] = null
        }
      }
    }
    read.received = reported
  } else {
    reported.forEach((id) => read.received.add(id))
  }
  applyReceivedActivityMarks(patch)
}

async function readHost(environmentId: string, read: HostRead, attempt: number): Promise<void> {
  if (useAppStore.getState().removedRuntimeEnvironmentIds?.has(environmentId)) {
    reads.delete(environmentId)
    return
  }
  read.reading = true
  const generation = getRuntimeEnvironmentConnectionGeneration(environmentId)
  const since =
    read.epoch !== null && read.revision !== null && read.revisionAt === generation
      ? { epoch: read.epoch, sinceRevision: read.revision }
      : {}
  let failed = false
  try {
    const result = await callRuntimeRpc<AgentActivityMarksResult>(
      { kind: 'environment', environmentId },
      AGENT_ACTIVITY_MARKS_METHOD,
      since,
      // Event-driven bookkeeping: never wake an idle host or count as user activity.
      { suppressFeatureInteraction: true, background: true }
    )
    if (isRecord(result) && typeof result.epoch === 'string') {
      applyResult(environmentId, read, result, generation)
    }
  } catch (error) {
    if (error instanceof RuntimeRpcCallError && error.code === 'method_not_found') {
      read.unsupportedAt = generation
    } else {
      failed = true
    }
  } finally {
    read.reading = false
  }
  if (read.queued) {
    read.queued = false
    void readHost(environmentId, read, 0)
    return
  }
  const delay = failed ? RETRY_DELAYS_MS[attempt] : undefined
  if (delay !== undefined) {
    read.retryTimer = setTimeout(() => {
      read.retryTimer = null
      void readHost(environmentId, read, attempt + 1)
    }, delay)
  }
}
