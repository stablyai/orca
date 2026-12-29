import type {
  ActivityMirrorChange,
  ActivityMirrorField,
  ActivityMirrorRequest
} from '#shared/window-ownership/activity-window-mirror'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { useAppStore } from '@/store/index'
import {
  replaceRecordEntries,
  replaceTabBuckets
} from '@/store/record-transitions/keyed-record-transitions'
import type { AgentStatusReplacement } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AppState } from '@/store/types'
import {
  isSeamTabMapField,
  SEAM_SCOPED_TAB_RECORD_FIELDS,
  SEAM_TAB_MAP_FIELDS
} from '@/store/workspace-layout/seam-record-fields'
import { ownWorkspaceValues } from '@/lib/workspace/ownership/own-workspace-entries'
import { ActivityMirrorRows, type ActivityMirrorTouched } from './activity-mirror-rows'

const PUBLISH_INTERVAL_MS = 100

const RECORD_FIELDS = [
  ...SEAM_TAB_MAP_FIELDS,
  SEAM_SCOPED_TAB_RECORD_FIELDS[0],
  'runtimeAgentOrchestrationByPaneKey',
  'remoteAgentOrchestrationByHost',
  'migrationUnsupportedByPtyId'
] as const satisfies readonly (ActivityMirrorField & keyof AppState)[]
type RecordField = (typeof RECORD_FIELDS)[number]
const WATCHED_FIELDS = [...RECORD_FIELDS, 'agentStatusByPaneKey'] as const

type SentRows = Map<ActivityMirrorField, Map<string, unknown>>

function heldTabIds(state: AppState): Set<string> {
  const ids = new Set<string>()
  for (const field of SEAM_TAB_MAP_FIELDS) {
    for (const tabs of ownWorkspaceValues<readonly { id: string }[]>(state[field])) {
      for (const tab of tabs) {
        ids.add(tab.id)
      }
    }
  }
  return ids
}

function readStatuses(
  state: AppState,
  sharedStatuses: boolean
): [held: Map<string, unknown>, shared: Map<string, unknown>] {
  const tabIds = heldTabIds(state)
  const held = new Map<string, unknown>()
  const shared = new Map<string, unknown>()
  for (const [paneKey, status] of state.agentStatusByPaneKey) {
    const tabId = parsePaneKey(paneKey)?.tabId
    if (tabId !== undefined && tabIds.has(tabId)) {
      held.set(paneKey, status)
    } else if (sharedStatuses) {
      shared.set(paneKey, status)
    }
  }
  return [held, shared]
}

function diffInto(
  changes: ActivityMirrorChange[],
  field: ActivityMirrorField,
  previous: ReadonlyMap<string, unknown> | undefined,
  next: ReadonlyMap<string, unknown>
): void {
  for (const [key, value] of next) {
    if (previous?.get(key) !== value) {
      changes.push([field, key, value])
    }
  }
  for (const key of previous?.keys() ?? []) {
    if (!next.has(key)) {
      changes.push([field, key, null])
    }
  }
}

export function installActivityWindowPublisher(): () => void {
  const api = window.api.activityWindow
  if (!api) {
    return () => {}
  }
  let request: ActivityMirrorRequest | null = null
  let sent: SentRows = new Map()
  let sentFrom: AppState | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopWatching: (() => void) | null = null
  let disposed = false

  const publish = (full: boolean): void => {
    if (!request) {
      return
    }
    const state = useAppStore.getState()
    const previous = full ? null : sentFrom
    const base: SentRows = full ? new Map() : sent
    const changes: ActivityMirrorChange[] = []
    const next: SentRows = new Map(base)
    for (const field of RECORD_FIELDS) {
      if (previous?.[field] !== state[field]) {
        const rows = new Map<string, unknown>(Object.entries(state[field]))
        diffInto(changes, field, base.get(field), rows)
        next.set(field, rows)
      }
    }
    if (
      !previous ||
      previous.agentStatusByPaneKey !== state.agentStatusByPaneKey ||
      previous.tabsByWorktree !== state.tabsByWorktree ||
      previous.unifiedTabsByWorktree !== state.unifiedTabsByWorktree
    ) {
      const [held, shared] = readStatuses(state, request.sharedStatuses)
      diffInto(changes, 'heldStatuses', base.get('heldStatuses'), held)
      diffInto(changes, 'sharedStatuses', base.get('sharedStatuses'), shared)
      next.set('heldStatuses', held)
      next.set('sharedStatuses', shared)
    }
    sent = next
    sentFrom = state
    if (full || changes.length > 0) {
      void api.publishMirror({ full, changes }).catch(() => {})
    }
  }
  const start = (next: ActivityMirrorRequest): void => {
    request = next
    stopWatching ??= useAppStore.subscribeKeys(WATCHED_FIELDS, () => {
      timer ??= setTimeout(() => {
        timer = null
        publish(false)
      }, PUBLISH_INTERVAL_MS)
    })
    publish(true)
  }
  const stop = (): void => {
    stopWatching?.()
    stopWatching = null
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    request = null
    sent = new Map()
    sentFrom = null
  }
  const offRequest = api.onMirrorRequest(start)
  const offStop = api.onMirrorStop(stop)
  void api
    .mirrorRequest()
    .then((next) => {
      if (next && !request && !disposed) {
        start(next)
      }
    })
    .catch(() => {})
  return () => {
    disposed = true
    stop()
    offRequest()
    offStop()
  }
}

function recordReplacements(
  previous: Readonly<Record<string, unknown>>,
  keys: ReadonlySet<string>,
  read: (key: string) => unknown
): [string, unknown][] {
  const replacements: [string, unknown][] = []
  for (const key of keys) {
    const value = read(key) ?? null
    if ((Object.hasOwn(previous, key) ? previous[key] : null) !== value) {
      replacements.push([key, value])
    }
  }
  return replacements
}

function writeTouched(rows: ActivityMirrorRows, touched: ActivityMirrorTouched): void {
  if (touched.size === 0) {
    return
  }
  useAppStore.setState((state) => {
    const patch: Partial<AppState> = {}
    for (const field of RECORD_FIELDS) {
      const keys = touched.get(field)
      const replacements = keys
        ? recordReplacements(state[field], keys, (key) => rows.value(field, key))
        : []
      if (replacements.length > 0) {
        Object.assign(patch, replaceField(state, field, replacements))
      }
    }
    const statusKeys = new Set([
      ...(touched.get('heldStatuses') ?? []),
      ...(touched.get('sharedStatuses') ?? [])
    ])
    if (statusKeys.size > 0) {
      const replacements = Array.from(
        statusKeys,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: main relays these only from full-trust windows, which read them from this same store field.
        (paneKey) => [paneKey, rows.status(paneKey) ?? null] as AgentStatusReplacement
      )
      const statuses = state.agentStatusByPaneKey.replace(replacements)
      if (statuses !== state.agentStatusByPaneKey) {
        patch.agentStatusByPaneKey = statuses
        patch.agentStatusEpoch = state.agentStatusEpoch + 1
      }
    }
    return patch
  })
}

function replaceField(
  state: AppState,
  field: RecordField,
  replacements: [string, unknown][]
): Partial<AppState> {
  const patch = isSeamTabMapField(field)
    ? {
        [field]: replaceTabBuckets(
          state[field],
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: main relays these only from full-trust windows, which read them from this same store field.
          replacements as [string, { id: string }[] | null][]
        )
      }
    : { [field]: replaceRecordEntries<unknown>(state[field], replacements) }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each value came from the same field of a workspace window's store.
  return patch as Partial<AppState>
}

export function receiveActivityWindowMirror(onFirstFrame: () => void): () => void {
  const api = window.api.activityWindowView
  if (!api) {
    return () => {}
  }
  const rows = new ActivityMirrorRows()
  let first = true
  const offFrame = api.onMirrorFrame((frame) => {
    writeTouched(rows, rows.apply(frame))
    if (first) {
      first = false
      onFirstFrame()
    }
  })
  const offGone = api.onWindowGone((windowKey) => writeTouched(rows, rows.drop(windowKey)))
  void api.receiveMirror().catch(() => {})
  return () => {
    offFrame()
    offGone()
  }
}
