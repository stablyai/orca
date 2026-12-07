import { useAppStore } from '@/store'
import { useRunningTerminalCloseConfirmStore } from '@/store/slices/tabs/closing/running-terminal-close-confirm'
import type { TerminalTabCloseReason } from '@/store/terminals/retirement/terminal-tab-retirement'
import type { TerminalTabCloseIntent } from './terminal-tab-close-intent'
import { resolveBusyPtyCloseCopyKind } from './terminal-close-copy-kind'
import { canSleepInsteadOfClosingTab } from './terminal-close-sleep-eligibility'
import { probePtyRunningWork } from './pty-running-work-probe'
import { collectTabPtyIds, RUNNING_CLOSE_PROBE_TIMEOUT_MS } from './terminal-close-ptys'
import { revalidateTerminalCloseSleep } from './terminal-close-sleep'

export type RunningTerminalCloseGuardOptions = {
  force?: boolean
  rejectPinned?: boolean
  reason?: TerminalTabCloseIntent
  hostCloseReason?: TerminalTabCloseReason
  lifecyclePtyId?: string
  skipRunningProcessConfirm?: boolean
}

/** How long the prompt waits on the workspace check; past it, the prompt opens without Sleep. */
const SLEEP_OFFER_CHECK_TIMEOUT_MS = 1_000

/** Whether the workspace can sleep, or false once SLEEP_OFFER_CHECK_TIMEOUT_MS passes without an answer. */
function checkSleepOffer(worktreeId: string, terminalTabId: string): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), SLEEP_OFFER_CHECK_TIMEOUT_MS)
  })
  return Promise.race([
    // One scan is enough to offer it: choosing Sleep runs the full check, idle re-scan included.
    revalidateTerminalCloseSleep(worktreeId, terminalTabId, { rescanIdle: false }).catch(
      () => false
    ),
    timedOut
  ]).finally(() => clearTimeout(timer))
}

type PendingClose = { onCloses: (() => void)[]; onCancels: (() => void)[] }

// Closes still being checked, by tab. A repeated close joins the pending one, so one decision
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
  /** The workspace owning the tab; names it in the prompt and gates "Sleep workspace instead". */
  worktreeId?: string
  /** Work the user already agreed to stop is not running work to ask about. */
  consentedPtyId?: string
  onClose: () => void
  onCancel?: () => void
}): void {
  const { terminalTabId, worktreeId, consentedPtyId } = params
  const state = useAppStore.getState()
  const settings = state.settings
  const ptyIds = collectTabPtyIds(state, terminalTabId).filter((id) => id !== consentedPtyId)
  // Opt-out and no-PTY closes stay synchronous.
  if (ptyIds.length === 0 || settings?.skipCloseTerminalWithRunningProcessConfirm === true) {
    params.onClose()
    return
  }
  const joined = pendingCloses.get(terminalTabId)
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
  pendingCloses.set(terminalTabId, pending)
  const onClose = (): void => {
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
    pendingCloses.delete(terminalTabId)
    onClose()
  }
  let checkingSleep = false
  const openPrompt = (
    copyKind: ReturnType<typeof resolveBusyPtyCloseCopyKind>,
    canSleepInstead: boolean
  ): void => {
    useRunningTerminalCloseConfirmStore.getState().requestRunningTerminalCloseConfirm({
      terminalTabId,
      copyKind,
      ...(worktreeId ? { worktreeId } : {}),
      ...(canSleepInstead ? { canSleepInstead } : {}),
      ...(copyKind === 'agent' && worktreeId !== undefined
        ? { checkSleepOffer: () => checkSleepOffer(worktreeId, terminalTabId) }
        : {}),
      onConfirm: onClose,
      onCancel
    })
    // Claim ownership only once the prompt opens so thrown lookups can still fall through.
    decided = true
    pendingCloses.delete(terminalTabId)
  }
  const confirmClose = (busyPtyIds: readonly string[]): void => {
    if (decided || checkingSleep) {
      return
    }
    if (useAppStore.getState().settings?.skipCloseTerminalWithRunningProcessConfirm === true) {
      closeNow()
      return
    }
    const copyKind = resolveBusyPtyCloseCopyKind(terminalTabId, busyPtyIds)
    if (
      copyKind !== 'agent' ||
      worktreeId === undefined ||
      !canSleepInsteadOfClosingTab(useAppStore.getState(), {
        worktreeId,
        terminalTabId,
        busyPtyIds
      })
    ) {
      openPrompt(copyKind, false)
      return
    }
    // Why the whole workspace: sleeping stops every terminal in it, so offer it only when the same
    // check that runs on the click passes now, not just for this tab. Bounded so a slow host never
    // holds the prompt.
    checkingSleep = true
    void checkSleepOffer(worktreeId, terminalTabId)
      .then((canSleepInstead) => {
        checkingSleep = false
        if (decided) {
          return
        }
        const latest = useAppStore.getState()
        // The tab's terminals ended while the check ran: nothing is left to ask about, so finish
        // the close as a close with no running work would.
        if (collectTabPtyIds(latest, terminalTabId).every((id) => id === consentedPtyId)) {
          closeNow()
          return
        }
        // "Don't ask again" may have been chosen on another prompt while this one waited.
        if (latest.settings?.skipCloseTerminalWithRunningProcessConfirm === true) {
          closeNow()
          return
        }
        openPrompt(copyKind, canSleepInstead)
      })
      // Like the synchronous path, a thrown prompt falls through to the close.
      .catch(() => {
        closeNow()
      })
  }

  void probePtyRunningWork(ptyIds, { timeoutMs: RUNNING_CLOSE_PROBE_TIMEOUT_MS })
    .then((probes) => {
      if (decided) {
        return
      }
      // Unanswered probes are unknown; prompt for every candidate rather than kill uninspected remote work.
      if (probes.some((probe) => probe.timedOut)) {
        confirmClose(ptyIds)
        return
      }
      // "Could not tell" must not kill a bound pty's work (#33265); layout-only ids are often stale leaves that never answer.
      const boundPtyIds = new Set(useAppStore.getState().ptyIdsByTabId?.[terminalTabId] ?? [])
      const busyPtyIds = probes
        .filter(
          (probe) =>
            probe.verdict === 'live' ||
            (probe.verdict === 'unverifiable' && boundPtyIds.has(probe.ptyId))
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
