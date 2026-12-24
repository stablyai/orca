import { savedWorkspaceCatalog } from '../../persistence/profile-save-domains'
import { PLUGIN_WORKSPACE_TERMINAL_LIMIT } from '../../../shared/plugins/workers/plugin-host-api-workspace-context'
import { deliverPluginEvent, pluginWorkersWantEvent } from '../events/plugin-event-delivery'
import type { PluginService } from '../plugin-service'
import {
  terminalMatchesHost,
  type PluginRuntimeDelegate
} from '../workers/host-api/plugin-host-service-bindings'
import {
  pluginWorkspaceTerminal,
  projectPluginWorkspaceContext,
  type PluginWorkspaceContext
} from '../workers/host-api/plugin-workspace-projection'

const WORKSPACE_CHANGE_DEBOUNCE_MS = 150
// Cap consecutive stale-read discards so continuous unrelated writes cannot starve delivery.
const MAX_STALE_READ_DISCARDS = 2

export type PluginWorkspaceChangeSnapshot = {
  change: { context: PluginWorkspaceContext }
  worktreeId: string | null
  hostId: string | null
}

export async function readPluginWorkspaceChange(
  delegate: PluginRuntimeDelegate,
  windowKey?: string
): Promise<PluginWorkspaceChangeSnapshot> {
  const context = await delegate.resolveActiveWorktreeContext(windowKey).catch(() => null)
  const terminals =
    context && !context.terminalsUnavailable
      ? await delegate
          .listTerminals(`id:${context.worktreeId}`, PLUGIN_WORKSPACE_TERMINAL_LIMIT, {
            includeVisualLayouts: false,
            ...(context.hostId ? { executionHostId: context.hostId } : {})
          })
          .then(({ terminals: rows }) =>
            rows
              .filter((row) => terminalMatchesHost(row, context.hostId))
              .map(pluginWorkspaceTerminal)
          )
          .catch(() => [])
      : []
  return {
    change: { context: projectPluginWorkspaceContext(context, terminals) },
    worktreeId: context?.worktreeId ?? null,
    hostId: context?.hostId ?? null
  }
}

export type PluginWorkspaceChangeEvents = {
  workersWantWorkspaceChanged(): boolean
  subscribedPanelsByWindow(): Map<string | null, Set<string>>
  emitToWorkers(payload: unknown): void
  emitToWindowPanels(windowKey: string | null, payload: unknown): void
  replayWorkspaceChanged(panelId: string, payload: unknown): void
  setWorkspaceReplayHandler?(
    handler: ((windowKey: string | null, panelId: string) => void) | null
  ): void
}

type WindowTrack = {
  generation: number
  hasScheduledChange: boolean
  timer: ReturnType<typeof setTimeout> | null
  draining: boolean
  discardedReads: number
  lastTargetKey: string | null | undefined
  lastSignature: string | null
  lastWorkerSignature: string | null
  pendingReplays: Set<string>
}

/** One serialized per-window coordinator for `workspace.changed` updates and initial replays. */
export function watchPluginWorkspaceContext(input: {
  delegate: PluginRuntimeDelegate
  events: PluginWorkspaceChangeEvents
  onSessionWritten: (listener: () => void) => () => void
  onStateWritten: (listener: (domains: readonly string[] | undefined) => void) => () => void
  onWindowOwnershipChanged?: (listener: () => void) => () => void
  delayMs?: number
}): () => void {
  const tracks = new Map<string | null, WindowTrack>()
  let disposed = false
  const delayMs = input.delayMs ?? WORKSPACE_CHANGE_DEBOUNCE_MS

  const getTrack = (windowKey: string | null): WindowTrack => {
    let track = tracks.get(windowKey)
    if (!track) {
      track = {
        generation: 0,
        hasScheduledChange: false,
        timer: null,
        draining: false,
        discardedReads: 0,
        lastTargetKey: undefined,
        lastSignature: null,
        lastWorkerSignature: null,
        pendingReplays: new Set()
      }
      tracks.set(windowKey, track)
    }
    return track
  }

  const clearTimer = (track: WindowTrack): void => {
    if (track.timer !== null) {
      clearTimeout(track.timer)
      track.timer = null
    }
  }

  const drainWindow = (windowKey: string | null): void => {
    if (disposed) {
      return
    }
    const track = getTrack(windowKey)
    if (track.draining) {
      return
    }
    track.draining = true
    void (async (): Promise<void> => {
      try {
        while (!disposed) {
          const subscribedPanels = input.events.subscribedPanelsByWindow().get(windowKey)
          const needsWorkers = windowKey === null && input.events.workersWantWorkspaceChanged()
          for (const panelId of track.pendingReplays) {
            if (!subscribedPanels?.has(panelId)) {
              track.pendingReplays.delete(panelId)
            }
          }
          if (!needsWorkers && !subscribedPanels?.size) {
            clearTimer(track)
            tracks.delete(windowKey)
            return
          }
          const readGeneration = track.generation
          const readScheduledChange = track.hasScheduledChange
          track.hasScheduledChange = false
          if (windowKey !== null && input.delegate.windowTargetKey) {
            track.lastTargetKey = input.delegate.windowTargetKey(windowKey)
          }
          const replayTargets = new Set(track.pendingReplays)
          const { change, worktreeId, hostId } = await readPluginWorkspaceChange(
            input.delegate,
            windowKey ?? undefined
          )
          if (disposed) {
            return
          }
          if (track.generation !== readGeneration) {
            if (track.discardedReads < MAX_STALE_READ_DISCARDS) {
              track.discardedReads += 1
              if (track.timer !== null) {
                return
              }
              continue
            }
            track.discardedReads = 0
          } else {
            track.discardedReads = 0
          }
          const signature = JSON.stringify({ worktreeId, hostId, change })
          // A first panel replay seeds the panel baseline without waking dormant workers.
          const isBaselineReplay = track.lastSignature === null && !readScheduledChange
          const panelChanged = signature !== track.lastSignature
          track.lastSignature = signature
          const notifyWorkers =
            windowKey === null &&
            (readScheduledChange || (panelChanged && !isBaselineReplay)) &&
            input.events.workersWantWorkspaceChanged() &&
            signature !== track.lastWorkerSignature
          if (notifyWorkers) {
            track.lastWorkerSignature = signature
            input.events.emitToWorkers(change)
          }
          if (panelChanged && !isBaselineReplay) {
            track.pendingReplays.clear()
            input.events.emitToWindowPanels(windowKey, change)
          } else if (replayTargets.size > 0) {
            for (const panelId of replayTargets) {
              track.pendingReplays.delete(panelId)
              input.events.replayWorkspaceChanged(panelId, change)
            }
          }
          if (
            (track.generation === readGeneration && track.pendingReplays.size === 0) ||
            track.timer !== null
          ) {
            return
          }
        }
      } finally {
        // Why: cleared in the same turn as the last loop-exit check, so no replay can strand.
        track.draining = false
      }
    })()
  }

  const scheduleWindow = (windowKey: string | null): void => {
    if (disposed) {
      return
    }
    const track = getTrack(windowKey)
    track.generation += 1
    track.hasScheduledChange = true
    if (track.timer === null) {
      track.timer = setTimeout(() => {
        track.timer = null
        drainWindow(windowKey)
      }, delayMs)
    }
  }

  const scheduleTargets = (secondaryOnly: boolean): void => {
    const targets = new Set<string | null>([
      ...input.events.subscribedPanelsByWindow().keys(),
      ...tracks.keys()
    ])
    if (!secondaryOnly && input.events.workersWantWorkspaceChanged()) {
      targets.add(null)
    }
    for (const key of targets) {
      if (secondaryOnly) {
        if (key === null) {
          continue
        }
        const track = tracks.get(key)
        if (
          input.delegate.windowTargetKey &&
          track?.lastTargetKey !== undefined &&
          input.delegate.windowTargetKey(key) === track.lastTargetKey
        ) {
          continue
        }
      }
      scheduleWindow(key)
    }
  }

  input.events.setWorkspaceReplayHandler?.((windowKey, panelId) => {
    if (disposed) {
      return
    }
    const track = getTrack(windowKey)
    track.pendingReplays.add(panelId)
    clearTimer(track)
    drainWindow(windowKey)
  })

  const stopSession = input.onSessionWritten(() => scheduleTargets(false))
  // A folder workspace rename reaches the context through the catalog, not the session.
  const stopCatalog = input.onStateWritten((domains) => {
    if (savedWorkspaceCatalog(domains)) {
      scheduleTargets(false)
    }
  })
  // Ownership changes only update secondary window views; main's focus comes from session writes.
  const stopOwnership = input.onWindowOwnershipChanged?.(() => scheduleTargets(true))

  return () => {
    disposed = true
    input.events.setWorkspaceReplayHandler?.(null)
    stopSession()
    stopCatalog()
    stopOwnership?.()
    for (const track of tracks.values()) {
      clearTimer(track)
    }
    tracks.clear()
  }
}

export function pluginServiceWorkspaceChangeEvents(service: {
  options: Pick<PluginService['options'], 'isPluginSystemEnabled'>
  panelBridge: Pick<
    PluginService['panelBridge'],
    'isDisposed' | 'subscribedPanelsByWindow' | 'publishEvent' | 'setWorkspaceReplayHandler'
  >
  eventDelivery: PluginService['eventDelivery']
  getDiscovered: PluginService['getDiscovered']
  isApprovedPlugin: PluginService['isApprovedPlugin']
}): PluginWorkspaceChangeEvents {
  const isActive = (): boolean =>
    service.options.isPluginSystemEnabled() && !service.panelBridge.isDisposed()
  return {
    workersWantWorkspaceChanged: () =>
      isActive() &&
      pluginWorkersWantEvent('workspace.changed', service.getDiscovered(), (p) =>
        service.isApprovedPlugin(p)
      ),
    subscribedPanelsByWindow: () =>
      isActive() ? service.panelBridge.subscribedPanelsByWindow('workspace.changed') : new Map(),
    emitToWorkers: (payload) => {
      if (isActive()) {
        deliverPluginEvent({ event: 'workspace.changed', payload, ...service.eventDelivery })
      }
    },
    emitToWindowPanels: (windowKey, payload) => {
      if (isActive()) {
        service.panelBridge.publishEvent('workspace.changed', payload, { windowKey })
      }
    },
    replayWorkspaceChanged: (panelId, payload) => {
      if (isActive()) {
        service.panelBridge.publishEvent('workspace.changed', payload, { panelId })
      }
    },
    setWorkspaceReplayHandler: (handler) => service.panelBridge.setWorkspaceReplayHandler(handler)
  }
}
