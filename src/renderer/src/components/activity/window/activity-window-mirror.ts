import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { currentWindowKey } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import type { AgentStatusReplacement } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AppState } from '@/store/types'
import {
  isSeamTabMapField,
  markPatchFullResync,
  SEAM_SCOPED_TAB_RECORD_FIELDS,
  SEAM_TAB_MAP_FIELDS
} from '@/store/workspace-layout/seam-record-fields'

// Each window's store holds only its own tabs, so the Activity window lists what the others send it.
const CHANNEL = 'orca:activity-window-mirror'
const PUBLISH_INTERVAL_MS = 100

const MIRRORED_RECORDS = [
  ...SEAM_TAB_MAP_FIELDS,
  SEAM_SCOPED_TAB_RECORD_FIELDS[0],
  'runtimeAgentOrchestrationByPaneKey',
  'remoteAgentOrchestrationByHost',
  'migrationUnsupportedByPtyId'
] as const satisfies readonly (keyof AppState)[]
const STATUSES = 'agentStatusByPaneKey'
const MIRRORED_FIELDS = [...MIRRORED_RECORDS, STATUSES] as const

type MirroredField = (typeof MIRRORED_FIELDS)[number]
type MirroredRows = Map<MirroredField, Map<string, unknown>>

/** One key of one field; null once the window no longer holds it. */
type MirrorChange = readonly [field: MirroredField, key: string, value: unknown]

type MirrorMessage =
  /** The Activity window opened, or met a new window: send everything. */
  | { type: 'request' }
  | { type: 'window-opened' }
  | { type: 'activity-closed' }
  /** `full` replaces all this window sent before. */
  | { type: 'update'; windowKey: string; full: boolean; changes: MirrorChange[] }

function readRows(state: AppState): MirroredRows {
  return new Map(
    MIRRORED_FIELDS.map((field) => [
      field,
      new Map<string, unknown>(
        field === STATUSES ? state.agentStatusByPaneKey : Object.entries(state[field])
      )
    ])
  )
}

function changesBetween(before: MirroredRows, after: MirroredRows): MirrorChange[] {
  const changes: MirrorChange[] = []
  for (const field of MIRRORED_FIELDS) {
    const previous = before.get(field)
    const next = after.get(field)
    for (const [key, value] of next ?? []) {
      if (previous?.get(key) !== value) {
        changes.push([field, key, value])
      }
    }
    for (const key of previous?.keys() ?? []) {
      if (!next?.has(key)) {
        changes.push([field, key, null])
      }
    }
  }
  return changes
}

/** Runs in every window that draws workspaces; it sends nothing until an Activity window asks. */
export function installActivityWindowPublisher(): () => void {
  const channel = new BroadcastChannel(CHANNEL)
  const windowKey = currentWindowKey()
  const post = (message: MirrorMessage): void => channel.postMessage(message)
  let sent: MirroredRows = new Map()
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopWatching: (() => void) | null = null

  const publish = (full: boolean): void => {
    const rows = readRows(useAppStore.getState())
    const changes = changesBetween(full ? new Map() : sent, rows)
    if (full || changes.length > 0) {
      post({ type: 'update', windowKey, full, changes })
    }
    sent = rows
  }
  const stop = (): void => {
    stopWatching?.()
    stopWatching = null
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    sent = new Map()
  }
  const watch = (): (() => void) =>
    useAppStore.subscribeKeys(MIRRORED_FIELDS, () => {
      timer ??= setTimeout(() => {
        timer = null
        publish(false)
      }, PUBLISH_INTERVAL_MS)
    })
  channel.onmessage = ({ data }: MessageEvent<MirrorMessage>) => {
    if (data.type === 'request') {
      stopWatching ??= watch()
      publish(true)
    } else if (data.type === 'activity-closed') {
      stop()
    }
  }
  const stopActivityGone = window.api.activityWindow?.onActivityGone(stop)
  post({ type: 'window-opened' })
  return () => {
    stop()
    stopActivityGone?.()
    channel.close()
  }
}

function hasId(value: unknown): value is { id: unknown } {
  return typeof value === 'object' && value !== null && 'id' in value
}

/** A window also keeps copies of other windows' statuses, which can lag: the one with the tab decides. */
function windowsByTab(windows: readonly MirroredRows[]): Map<unknown, MirroredRows[]> {
  const byTab = new Map<unknown, MirroredRows[]>()
  for (const rows of windows) {
    const tabIds = new Set<unknown>()
    for (const field of SEAM_TAB_MAP_FIELDS) {
      for (const tabs of rows.get(field)?.values() ?? []) {
        for (const tab of [tabs].flat()) {
          if (hasId(tab)) {
            tabIds.add(tab.id)
          }
        }
      }
    }
    for (const tabId of tabIds) {
      byTab.set(tabId, [...(byTab.get(tabId) ?? []), rows])
    }
  }
  return byTab
}

function newestStatus(statuses: readonly unknown[]): unknown {
  const updatedAt = (status: unknown): number =>
    typeof status === 'object' && status !== null && 'updatedAt' in status
      ? Number(status.updatedAt)
      : 0
  return statuses.toSorted((a, b) => updatedAt(b) - updatedAt(a))[0]
}

/** Windows can share a workspace or a host, each holding its own part of the value under that key. */
function mergeValues(field: MirroredField, values: readonly unknown[]): unknown {
  if (values.length < 2) {
    return values[0]
  }
  if (isSeamTabMapField(field)) {
    const tabs = values.flat().filter(hasId)
    return Array.from(new Map(tabs.map((tab) => [tab.id, tab])).values())
  }
  if (field === STATUSES) {
    return newestStatus(values)
  }
  return field === 'remoteAgentOrchestrationByHost' ? Object.assign({}, ...values) : values.at(-1)
}

/** Runs in the Activity window: keeps its store on what the other windows hold. */
export function receiveActivityWindowMirror(onFirstUpdate: () => void): () => void {
  const channel = new BroadcastChannel(CHANNEL)
  const post = (message: MirrorMessage): void => channel.postMessage(message)
  const rowsByWindow = new Map<string, MirroredRows>()
  const retired = new Set<string>()

  const apply = (changes: readonly MirrorChange[]): void => {
    const state = useAppStore.getState()
    const windows = Array.from(rowsByWindow.values())
    const records = new Map<MirroredField, Record<string, unknown>>()
    const statuses: AgentStatusReplacement[] = []
    let tabHolders: Map<unknown, MirroredRows[]> | null = null
    for (const [field, key] of changes) {
      if (field === STATUSES && windows.length > 1) {
        tabHolders ??= windowsByTab(windows)
      }
      const holders =
        field === STATUSES && tabHolders
          ? (tabHolders.get(parsePaneKey(key)?.tabId) ?? [])
          : windows
      const values = Array.from(holders.length > 0 ? holders : windows, (rows) =>
        rows.get(field)?.get(key)
      ).filter((value) => value !== undefined && value !== null)
      const merged = mergeValues(field, values)
      if (field === STATUSES) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readRows took this value from the same field of another window's store.
        statuses.push([key, merged ?? null] as AgentStatusReplacement)
        continue
      }
      const record = records.get(field) ?? { ...state[field] }
      records.set(field, record)
      if (merged === undefined) {
        delete record[key]
      } else {
        record[key] = merged
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each value came from the same field of another window's store.
    const patch = Object.fromEntries(records) as Partial<AppState>
    useAppStore.setState((current) => ({
      ...markPatchFullResync(patch, 'host-mirror-frame', current),
      ...(statuses.length > 0
        ? {
            agentStatusByPaneKey: current.agentStatusByPaneKey.replace(statuses),
            agentStatusEpoch: current.agentStatusEpoch + 1
          }
        : {})
    }))
  }
  let first = true
  channel.onmessage = ({ data }: MessageEvent<MirrorMessage>) => {
    if (data.type === 'window-opened') {
      post({ type: 'request' })
      return
    }
    if (data.type !== 'update') {
      return
    }
    // A closed or crashed window's last update can arrive after main reported it; only a full resend counts.
    if (retired.has(data.windowKey)) {
      if (!data.full) {
        return
      }
      retired.delete(data.windowKey)
    }
    const previous: MirroredRows = rowsByWindow.get(data.windowKey) ?? new Map()
    const rows: MirroredRows = data.full ? new Map() : previous
    for (const [field, key, value] of data.changes) {
      const held = rows.get(field) ?? new Map<string, unknown>()
      rows.set(field, held)
      if (value === null) {
        held.delete(key)
      } else {
        held.set(key, value)
      }
    }
    rowsByWindow.set(data.windowKey, rows)
    apply(data.full ? changesBetween(previous, rows) : data.changes)
    if (first) {
      first = false
      onFirstUpdate()
    }
  }
  // A destroyed or crashed window says nothing itself, so main reports it.
  const stopWindowClosed = window.api.activityWindow?.onWindowClosed((windowKey) => {
    retired.add(windowKey)
    const rows = rowsByWindow.get(windowKey)
    if (rows) {
      rowsByWindow.delete(windowKey)
      apply(changesBetween(rows, new Map()))
    }
    // A reloaded successor's resend may have come before this notice, on the other channel.
    post({ type: 'request' })
  })
  const onPageHide = (): void => post({ type: 'activity-closed' })
  window.addEventListener('pagehide', onPageHide)
  post({ type: 'request' })
  return () => {
    window.removeEventListener('pagehide', onPageHide)
    stopWindowClosed?.()
    onPageHide()
    channel.close()
  }
}
