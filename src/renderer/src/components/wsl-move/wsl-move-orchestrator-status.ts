/**
 * The general migration's per-distro state, as main publishes it. Read only while WSL
 * hosts are on in this window: with them off nothing subscribes and no IPC is made. A toast
 * marks a live change to done or parked, never a state that was already there on load.
 */
import { create } from 'zustand'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { wslMoveOrchestratorParkedToast } from './wsl-move-orchestrator-copy'
import { wslMoveMovedNothing, wslMoveNotFoundText } from './WslMoveNotFoundLine'
import { refreshWslMoveHostCatalogs } from './wsl-move-host-catalog-refresh'
import {
  showWslAutoMoveNotices,
  wslAutoMoveNoticesChatsChanged,
  wslAutoMoveNoticesGainNames
} from './wsl-move-auto-move-notice'
import type { WslAutoMoveNoticeProjectName } from './wsl-move-auto-move-notice-skipped'
import { wslMoveVisibleNotice } from '../../../../shared/wsl-move/wsl-move-orchestrator-notice'
import { useAppStore } from '@/store'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { selectFolderWorkspaceOnHost } from '@/store/workspaces/catalog/folder-workspace-record-index'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'

/** A skipped project's name, from this computer's row: another host's can carry the same id. */
const projectName: WslAutoMoveNoticeProjectName = (id, kind) => {
  const state = useAppStore.getState()
  return kind === 'folder'
    ? selectFolderWorkspaceOnHost(state, id, LOCAL_EXECUTION_HOST_ID)?.name
    : state.repos.find(
        (repo) => repo.id === id && getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
      )?.displayName
}

/** `choicesLoaded`: main read the saved choices, so a missing record means none, not one unread. */
type StatusState = { records: Record<string, WslMoveOrchestratorRecord>; choicesLoaded: boolean }

export const useWslMoveOrchestratorStatus = create<StatusState>(() => ({
  records: byDistro([]),
  choicesLoaded: false
}))

/**
 * WSL compares distro names case-insensitively. Not the journal key from wsl-move-cutover: that
 * module pulls node-only code into the renderer bundle.
 */
export function wslMoveOrchestratorDistroKey(distro: string): string {
  return distro.trim().toLowerCase()
}

export function wslMoveOrchestratorRecordFor(
  records: Record<string, WslMoveOrchestratorRecord>,
  distro: string
): WslMoveOrchestratorRecord | undefined {
  return records[wslMoveOrchestratorDistroKey(distro)]
}

/** Without a prototype: a distro may be called "constructor". */
function byDistro(
  list: readonly WslMoveOrchestratorRecord[]
): Record<string, WslMoveOrchestratorRecord> {
  return Object.setPrototypeOf(
    Object.fromEntries(list.map((record) => [wslMoveOrchestratorDistroKey(record.distro), record])),
    null
  )
}

/** Toasts for what became done or parked since the last update; none for a first load. */
function announce(
  previous: Record<string, WslMoveOrchestratorRecord>,
  next: Record<string, WslMoveOrchestratorRecord>
): void {
  for (const [key, record] of Object.entries(next)) {
    const before = previous[key]?.state.kind
    if (record.state.kind === before) {
      continue
    }
    // Orca's own moves have a notice that stays until dismissed instead.
    if (wslMoveVisibleNotice(record)) {
      continue
    }
    if (wslMoveMovedNothing(record)) {
      const message = wslMoveNotFoundText(translate, record)
      if (message) {
        toast(message)
      }
    } else if (record.state.kind === 'done') {
      toast.success(
        translate('wslMove.orchestrator.doneToast', 'Projects moved to the {{distro}} host', {
          distro: record.distro
        })
      )
    } else if (record.state.kind === 'parked') {
      const message = wslMoveOrchestratorParkedToast(record)
      if (message) {
        toast(message)
      }
    }
  }
}

/** Starts following main's records; returns the stop. Call only while WSL hosts are on. */
export function followWslMoveOrchestratorStatus(): () => void {
  let live = true
  let loaded = false
  const stop = window.api.wslMove.onOrchestratorStatus((list, choicesLoaded) => {
    if (!live) {
      return
    }
    const next = byDistro(list)
    if (loaded) {
      const previous = useWslMoveOrchestratorStatus.getState().records
      announce(previous, next)
      refreshWslMoveHostCatalogs(previous, next)
    }
    loaded = true
    useWslMoveOrchestratorStatus.setState({ records: next, choicesLoaded })
    showWslAutoMoveNotices(list, projectName)
  })
  void window.api.wslMove.listOrchestrator().then((list) => {
    // A live update that arrived first is newer; null means main's first publish is the snapshot.
    if (live && !loaded && list) {
      loaded = true
      // Main answers a list only once the saved choices are read.
      useWslMoveOrchestratorStatus.setState({ records: byDistro(list), choicesLoaded: true })
      showWslAutoMoveNotices(list, projectName)
    }
  })
  // After the move's reload the repo lists load after the notice (the host's rows first): redraw
  // when a repo it could not name gains a name (a repo removed since never
  // redraws it), or when the chats that stayed on this computer come or go.
  const stopNames = useAppStore.subscribe((state, previous) => {
    if (
      live &&
      loaded &&
      (((state.repos !== previous.repos ||
        state.projectGroups !== previous.projectGroups ||
        selectFolderWorkspaces(state) !== selectFolderWorkspaces(previous)) &&
        wslAutoMoveNoticesGainNames(projectName)) ||
        ((state.wslMovedProjects !== previous.wslMovedProjects ||
          state.unifiedTabsByWorktree !== previous.unifiedTabsByWorktree ||
          selectFolderWorkspaces(state) !== selectFolderWorkspaces(previous) ||
          selectWorktreesByRepo(state) !== selectWorktreesByRepo(previous)) &&
          wslAutoMoveNoticesChatsChanged()))
    ) {
      showWslAutoMoveNotices(
        Object.values(useWslMoveOrchestratorStatus.getState().records),
        projectName
      )
    }
  })
  return () => {
    live = false
    stop()
    stopNames()
    useWslMoveOrchestratorStatus.setState({ records: byDistro([]), choicesLoaded: false })
  }
}
