import { resolveWorktreeOperationRouteResult } from '@/lib/workspace/ownership/worktree-operation-route'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { locateTerminalTab } from '@/store/terminals/ownership/terminal-tab-location'
import { useAppStore } from '@/store'
import { noteUserClosesTab } from '@/runtime/rpc/calls/focused-host-gesture-wake'
import { useRunningTerminalCloseConfirmStore } from '@/store/slices/tabs/closing/running-terminal-close-confirm'
import type { TerminalTabCloseReason } from '@/store/terminals/retirement/terminal-tab-retirement'
import type { TerminalTabCloseIntent } from './terminal-tab-close-intent'
import { resolveBusyPtyCloseSubject } from './terminal-close-copy-kind'
import { probePtyRunningWork } from './pty-running-work-probe'
import {
  collectLeafPtyIds,
  collectTabPtyIds,
  RUNNING_CLOSE_PROBE_TIMEOUT_MS
} from './terminal-close-ptys'

type RunningTerminalCloseGuardOptions = {
  force?: boolean
  rejectPinned?: boolean
  reason?: TerminalTabCloseIntent
  hostCloseReason?: TerminalTabCloseReason
  lifecyclePtyId?: string
  skipRunningProcessConfirm?: boolean
}

type PendingClose = { onCloses: (() => void)[]; onCancels: (() => void)[] }

// Closes still being checked, by tab or split pane. A repeated close joins the pending one, so one decision
// answers every caller and a prompt the user already answered cannot come back.
const pendingCloses = new Map<string, PendingClose>()

/** Only interactive closes ask; lifecycle, bulk, CLI/RPC and confirmed re-entry skip this guard. */
export function shouldConfirmRunningTerminalClose(
  options?: RunningTerminalCloseGuardOptions
): boolean {
  if (options?.force === true || options?.rejectPinned === true) {
    return false
  }
  if (options?.skipRunningProcessConfirm === true || options?.lifecyclePtyId !== undefined) {
    return false
  }
  const isUserReason = (reason: TerminalTabCloseIntent | undefined): boolean =>
    reason === undefined || reason === 'user'
  return isUserReason(options?.reason) && isUserReason(options?.hostCloseReason)
}

export function guardRunningTerminalClose(params: {
  terminalTabId: string
  /** Only this split pane closes, so only its work is asked about. */
  leafId?: string
  /** The user goes on elsewhere in this workspace, so the click still counts for its host. */
  replacesTab?: boolean
  /** The workspace owning the tab; names it in the prompt. */
  worktreeId?: string
  /** Work the user already agreed to stop is not running work to ask about. */
  consentedPtyId?: string
  onClose: () => void
  onCancel?: () => void
}): void {
  const { terminalTabId, leafId, worktreeId, consentedPtyId } = params
  // A split pane's host closes it first, so that click may still start the host.
  const noteUserAct = (): void =>
    leafId || params.replacesTab ? undefined : noteUserClosesTab(worktreeId)
  noteUserAct()
  const state = useAppStore.getState()
  const settings = state.settings
  const ptyIds = leafId
    ? collectLeafPtyIds(state, terminalTabId, leafId)
    : collectTabPtyIds(state, terminalTabId).filter((id) => id !== consentedPtyId)
  const subjectKey = leafId ? [terminalTabId, leafId, ...ptyIds].join(':') : terminalTabId
  // Opt-out and no-PTY closes stay synchronous.
  if (ptyIds.length === 0 || settings?.skipCloseTerminalWithRunningProcessConfirm === true) {
    params.onClose()
    return
  }
  const joined = pendingCloses.get(subjectKey)
  if (joined) {
    joined.onCloses.push(params.onClose)
    if (params.onCancel) {
      joined.onCancels.push(params.onCancel)
    }
    return
  }
  const pending: PendingClose = {
    onCloses: [params.onClose],
    onCancels: params.onCancel ? [params.onCancel] : []
  }
  pendingCloses.set(subjectKey, pending)
  const onClose = (): void => {
    if (
      leafId &&
      collectLeafPtyIds(useAppStore.getState(), terminalTabId, leafId).some(
        (id) => !ptyIds.includes(id)
      )
    ) {
      // The pane runs another program by now; the answer was not about that one.
      guardRunningTerminalClose({ ...params, onClose: closeAll, onCancel })
      return
    }
    closeAll()
  }
  const closeAll = (): void => {
    for (const close of pending.onCloses) {
      close()
    }
  }
  const onCancel = (): void => {
    for (const cancel of pending.onCancels) {
      cancel()
    }
  }

  // Probe, timeout, and errors race; only the first decision may own the close.
  let decided = false
  const closeNow = (): void => {
    if (decided) {
      return
    }
    decided = true
    pendingCloses.delete(subjectKey)
    onClose()
  }
  const confirmClose = (busyPtyIds: readonly string[]): void => {
    if (decided) {
      return
    }
    if (useAppStore.getState().settings?.skipCloseTerminalWithRunningProcessConfirm === true) {
      closeNow()
      return
    }
    const current = useAppStore.getState()
    const subject = resolveBusyPtyCloseSubject(terminalTabId, busyPtyIds)
    const target =
      subject.agent === 'codex' &&
      busyPtyIds.length === 1 &&
      window.api.platform?.get().platform === 'darwin'
        ? locateTerminalTab(current.tabsByWorktree, terminalTabId)
        : null
    const route =
      target?.tab.launchAgent === 'codex' && target.tab.ptyId === busyPtyIds[0]
        ? resolveWorktreeOperationRouteResult(current, target.worktreeId)
        : null
    useRunningTerminalCloseConfirmStore.getState().requestRunningTerminalCloseConfirm({
      terminalTabId,
      ...(leafId ? { paneSubject: subjectKey } : {}),
      ...subject,
      codexExitHint:
        route?.kind === 'resolved' &&
        !route.route.runtimeEnvironmentId &&
        route.route.executionHostId === LOCAL_EXECUTION_HOST_ID,
      ...(worktreeId ? { worktreeId } : {}),
      onConfirm: () => {
        noteUserAct()
        onClose()
      },
      onCancel
    })
    // Claim ownership only once the prompt opens so thrown lookups can still fall through.
    decided = true
    pendingCloses.delete(subjectKey)
  }

  void probePtyRunningWork(ptyIds, {
    timeoutMs: RUNNING_CLOSE_PROBE_TIMEOUT_MS,
    leaveStoppedHost: true
  })
    .then((probes) => {
      if (decided) {
        return
      }
      // Unanswered probes are unknown; prompt for every candidate rather than kill uninspected remote work.
      if (probes.some((probe) => probe.timedOut)) {
        confirmClose(ptyIds)
        return
      }
      // "Could not tell" must not kill a bound pty's work (#33265); a tab's layout-only ids are often stale leaves that never answer, a split pane's is its own.
      const boundPtyIds = new Set(useAppStore.getState().ptyIdsByTabId?.[terminalTabId] ?? [])
      const busyPtyIds = probes
        .filter(
          (probe) =>
            probe.verdict === 'live' ||
            (probe.verdict === 'unverifiable' &&
              (leafId !== undefined || boundPtyIds.has(probe.ptyId)))
        )
        .map((probe) => probe.ptyId)
      if (busyPtyIds.length === 0) {
        closeNow()
        return
      }
      confirmClose(busyPtyIds)
    })
    // Probe never rejects, but decision callbacks can throw; retain the pane path’s feedback/fallback instead of silently blocking close.
    .catch(() => {
      closeNow()
    })
}
