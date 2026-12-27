import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { currentWindowKey } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import type { AgentStatusReplacement } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AppState } from '@/store/types'
import { markPatchFullResync } from '@/store/workspace-layout/seam-record-fields'

// Each window's store holds only its own tabs, so the Activity window lists what the others send it.
const CHANNEL = 'orca:activity-window-mirror'
const PUBLISH_INTERVAL_MS = 100

const MIRRORED_FIELDS = [
  'tabsByWorktree',
  'unifiedTabsByWorktree',
  'ptyIdsByTabId',
  'runtimeAgentOrchestrationByPaneKey',
  'remoteAgentOrchestrationByHost'
] as const satisfies readonly (keyof AppState)[]

type MirroredFields = Pick<AppState, (typeof MIRRORED_FIELDS)[number]>

type MirrorUpdate = {
  type: 'update'
  windowKey: string
  /** Everything the window holds, replacing what it sent before; otherwise only what changed. */
  full: boolean
  fields: Partial<MirroredFields>
  statuses: AgentStatusReplacement[]
}

type MirrorMessage =
  | MirrorUpdate
  /** The Activity window opened, or met a new window: send everything. */
  | { type: 'request' }
  | { type: 'window-opened' }
  | { type: 'window-closed'; windowKey: string }
  | { type: 'activity-closed' }

/** Runs in every window that draws workspaces; it sends nothing until an Activity window asks. */
export function installActivityWindowPublisher(): () => void {
  const channel = new BroadcastChannel(CHANNEL)
  const windowKey = currentWindowKey()
  const post = (message: MirrorMessage): void => channel.postMessage(message)
  let sentFields: Partial<MirroredFields> = {}
  let sentStatuses = new Map<string, AgentStatusEntry>()
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopWatching: (() => void) | null = null

  const publish = (full: boolean): void => {
    const state = useAppStore.getState()
    const fields: Partial<MirroredFields> = Object.fromEntries(
      MIRRORED_FIELDS.filter((field) => full || state[field] !== sentFields[field]).map((field) => [
        field,
        state[field]
      ])
    )
    const current = new Map(state.agentStatusByPaneKey)
    const statuses: AgentStatusReplacement[] = []
    for (const [paneKey, entry] of current) {
      if (full || sentStatuses.get(paneKey) !== entry) {
        statuses.push([paneKey, entry])
      }
    }
    for (const paneKey of full ? [] : sentStatuses.keys()) {
      if (!current.has(paneKey)) {
        statuses.push([paneKey, null])
      }
    }
    sentFields = { ...sentFields, ...fields }
    sentStatuses = current
    if (full || statuses.length > 0 || Object.keys(fields).length > 0) {
      post({ type: 'update', windowKey, full, fields, statuses })
    }
  }
  const stop = (): void => {
    stopWatching?.()
    stopWatching = null
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    sentFields = {}
    sentStatuses = new Map()
  }
  const watch = (): (() => void) =>
    useAppStore.subscribeKeys([...MIRRORED_FIELDS, 'agentStatusByPaneKey'], () => {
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
  const onPageHide = (): void => post({ type: 'window-closed', windowKey })
  window.addEventListener('pagehide', onPageHide)
  post({ type: 'window-opened' })
  return () => {
    window.removeEventListener('pagehide', onPageHide)
    onPageHide()
    stop()
    channel.close()
  }
}

type WindowMirror = { fields: Partial<MirroredFields>; statuses: Map<string, AgentStatusEntry> }

function mergedField<K extends keyof MirroredFields>(
  mirrors: Iterable<WindowMirror>,
  field: K
): MirroredFields[K] {
  return Object.assign({}, ...Array.from(mirrors, (mirror) => mirror.fields[field]))
}

/** Runs in the Activity window: keeps its store on what the other windows hold. */
export function receiveActivityWindowMirror(onFirstUpdate: () => void): () => void {
  const channel = new BroadcastChannel(CHANNEL)
  const post = (message: MirrorMessage): void => channel.postMessage(message)
  const mirrors = new Map<string, WindowMirror>()

  const apply = (
    changedFields: readonly (keyof MirroredFields)[],
    statuses: readonly AgentStatusReplacement[]
  ): void => {
    const fields: Partial<MirroredFields> = Object.fromEntries(
      changedFields.map((field) => [field, mergedField(mirrors.values(), field)])
    )
    useAppStore.setState((state) => ({
      ...markPatchFullResync(fields, 'host-mirror-frame', state),
      ...(statuses.length > 0
        ? {
            agentStatusByPaneKey: state.agentStatusByPaneKey.replace(statuses),
            agentStatusEpoch: state.agentStatusEpoch + 1
          }
        : {})
    }))
  }
  /** A pane this window stopped listing may have moved to another one, whose row then stays. */
  const heldElsewhere = (paneKey: string): AgentStatusEntry | null => {
    for (const mirror of mirrors.values()) {
      const entry = mirror.statuses.get(paneKey)
      if (entry) {
        return entry
      }
    }
    return null
  }
  const receive = (update: MirrorUpdate): void => {
    const previous = mirrors.get(update.windowKey)
    const statuses = new Map(update.full ? [] : previous?.statuses)
    for (const [paneKey, entry] of update.statuses) {
      if (entry) {
        statuses.set(paneKey, entry)
      } else {
        statuses.delete(paneKey)
      }
    }
    mirrors.set(update.windowKey, {
      fields: { ...previous?.fields, ...update.fields },
      statuses
    })
    const dropped = Array.from(previous?.statuses.keys() ?? []).filter((key) => !statuses.has(key))
    apply(
      MIRRORED_FIELDS.filter((field) => field in update.fields),
      [
        ...update.statuses.filter(([, entry]) => entry !== null),
        ...dropped.map((key) => [key, heldElsewhere(key)] as const)
      ]
    )
  }
  let first = true
  channel.onmessage = ({ data }: MessageEvent<MirrorMessage>) => {
    if (data.type === 'window-opened') {
      post({ type: 'request' })
    } else if (data.type === 'window-closed') {
      const closed = mirrors.get(data.windowKey)
      if (mirrors.delete(data.windowKey) && closed) {
        apply(
          MIRRORED_FIELDS,
          Array.from(closed.statuses.keys(), (key) => [key, heldElsewhere(key)] as const)
        )
      }
    } else if (data.type === 'update') {
      receive(data)
      if (first) {
        first = false
        onFirstUpdate()
      }
    }
  }
  const onPageHide = (): void => post({ type: 'activity-closed' })
  window.addEventListener('pagehide', onPageHide)
  post({ type: 'request' })
  return () => {
    window.removeEventListener('pagehide', onPageHide)
    onPageHide()
    channel.close()
  }
}
