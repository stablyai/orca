import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import type { WindowViewRecord } from '../../../../../shared/workspace-layout/persistence/window-view-record'
import { applyWorkspaceSessionEntriesPatch } from '../../../../../shared/workspace-session/workspace-session-entries-patch'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import type { SessionApi } from './workspace-session-host-persistence'

/** In-memory partitions that apply session patches and entry patches the way main stores them. */
type StoredViewState = {
  workspaces: Set<string>
  groups: Record<string, unknown>
  lastFocusedAt: Record<string, unknown>
  panes: Record<string, unknown>
  scrollback: Record<string, unknown>
  terminalRows: Record<string, unknown>
  tabLabels: Record<string, unknown>
}

type SimulatedPartition = {
  session: WorkspaceSessionState
  view: StoredViewState
}

export function createPartitionSimulator() {
  const partitions = new Map<ExecutionHostId, SimulatedPartition>()
  const ensure = (hostId: ExecutionHostId): SimulatedPartition => {
    let entry = partitions.get(hostId)
    if (!entry) {
      entry = {
        session: getDefaultWorkspaceSession(),
        view: {
          workspaces: new Set(),
          groups: {},
          lastFocusedAt: {},
          panes: {},
          scrollback: {},
          terminalRows: {},
          tabLabels: {}
        }
      }
      partitions.set(hostId, entry)
    }
    return entry
  }

  const applyView = (part: SimulatedPartition, view: WindowViewRecord | undefined): void => {
    if (!view) {
      return
    }
    const covered = new Set(view.workspaces)
    for (const ws of covered) {
      part.view.workspaces.add(ws)
    }
    const mergeWsMap = (
      target: Record<string, unknown>,
      incoming: Record<string, unknown> | undefined
    ): void => {
      if (!incoming) {
        return
      }
      for (const ws of covered) {
        delete target[ws]
      }
      Object.assign(target, incoming)
    }
    mergeWsMap(part.view.groups, view.groups)
    mergeWsMap(part.view.lastFocusedAt, view.lastFocusedAt)
    mergeWsMap(part.view.tabLabels, view.tabLabels)
    if (view.panes) {
      Object.assign(part.view.panes, view.panes)
    }
    if (view.scrollback) {
      Object.assign(part.view.scrollback, view.scrollback)
    }
    if (view.terminalRows) {
      Object.assign(part.view.terminalRows, view.terminalRows)
    }
  }

  const api: SessionApi = {
    get: async () => getDefaultWorkspaceSession(),
    patch: async (patch, hostId, view) => {
      const target = hostId ?? LOCAL_EXECUTION_HOST_ID
      const part = ensure(target)
      part.session = { ...part.session, ...patch }
      applyView(part, view)
    },
    patchEntries: async (patch, hostId, _relays, view) => {
      const target = hostId ?? LOCAL_EXECUTION_HOST_ID
      const part = ensure(target)
      part.session = {
        ...part.session,
        ...applyWorkspaceSessionEntriesPatch(part.session, patch)
      }
      applyView(part, view)
      // Main merges this field with other windows' ids and reports it normalized on every local save.
      const touchesActive =
        Object.hasOwn(patch.fields ?? {}, 'activeWorktreeIdsOnShutdown') ||
        Object.hasOwn(patch.entries ?? {}, 'activeWorktreeIdsOnShutdown')
      return target === LOCAL_EXECUTION_HOST_ID && touchesActive
        ? { status: 'applied', normalizedFields: ['activeWorktreeIdsOnShutdown'] }
        : { status: 'applied' }
    }
  }

  const snapshot = () => {
    const out: Record<
      string,
      {
        session: WorkspaceSessionState
        groups: Record<string, unknown>
        lastFocusedAt: Record<string, unknown>
        panes: Record<string, unknown>
        scrollback: Record<string, unknown>
        terminalRows: Record<string, unknown>
        tabLabels: Record<string, unknown>
      }
    > = {}
    for (const [hostId, part] of [...partitions.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      out[hostId] = {
        session: part.session,
        groups: part.view.groups,
        lastFocusedAt: part.view.lastFocusedAt,
        panes: part.view.panes,
        scrollback: part.view.scrollback,
        terminalRows: part.view.terminalRows,
        tabLabels: part.view.tabLabels
      }
    }
    return out
  }

  return { api, partitions, snapshot }
}
