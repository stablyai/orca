/**
 * The general migration's per-distro state (D3a-2), as main publishes it. Read only while WSL
 * hosts are on in this window: with them off nothing subscribes and no IPC is made. A toast
 * marks a live change to done or parked, never a state that was already there on load.
 */
import { create } from 'zustand'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { wslMoveOrchestratorParkedToast } from './wsl-move-orchestrator-copy'
import { refreshWslMoveHostCatalogs } from './wsl-move-host-catalog-refresh'
import { showWslAutoMoveNotices, wslAutoMoveNoticesMissNames } from './wsl-move-auto-move-notice'
import { wslMoveVisibleNotice } from '../../../../shared/wsl-move/wsl-move-orchestrator-notice'
import { useAppStore } from '@/store'

/** A skipped repo's name for the auto-move notice, from the lists this window holds. */
function repoName(repoId: string): string | undefined {
  return useAppStore.getState().repos.find((repo) => repo.id === repoId)?.displayName
}

/** `choicesLoaded`: main read the saved choices, so a missing record means none, not one unread. */
type StatusState = { records: Record<string, WslMoveOrchestratorRecord>; choicesLoaded: boolean }

export const useWslMoveOrchestratorStatus = create<StatusState>(() => ({
  records: {},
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

function byDistro(list: readonly WslMoveOrchestratorRecord[]) {
  return Object.fromEntries(
    list.map((record) => [wslMoveOrchestratorDistroKey(record.distro), record])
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
    if (record.state.kind === 'done') {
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
  // The repo lists loaded since the notices last changed: a name still missing won't come.
  let namesSettled = false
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
    namesSettled = false
    showWslAutoMoveNotices(list, repoName)
  })
  void window.api.wslMove.listOrchestrator().then((list) => {
    // A live update that arrived first is newer; null means main's first publish is the snapshot.
    if (live && !loaded && list) {
      loaded = true
      // Main answers a list only once the saved choices are read.
      useWslMoveOrchestratorStatus.setState({ records: byDistro(list), choicesLoaded: true })
      showWslAutoMoveNotices(list, repoName)
    }
  })
  // After the move's reload the repo lists load after the notice: name them once they do. A name
  // still missing from a loaded list is a repo since removed; the notices stop asking for it.
  const stopNames = useAppStore.subscribe((state, previous) => {
    if (
      live &&
      loaded &&
      !namesSettled &&
      state.repos !== previous.repos &&
      wslAutoMoveNoticesMissNames()
    ) {
      showWslAutoMoveNotices(
        Object.values(useWslMoveOrchestratorStatus.getState().records),
        repoName
      )
      namesSettled = state.repos.length > 0
    }
  })
  return () => {
    live = false
    stop()
    stopNames()
    useWslMoveOrchestratorStatus.setState({ records: {}, choicesLoaded: false })
  }
}
