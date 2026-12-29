import {
  getTerminalNoticeLifetime,
  retireTerminalNoticeLifetime
} from '@/store/terminals/retirement/terminal-notice-lifetime'
import { workerCloseDecision } from '@/lib/agent-session/resume/history/cli-chat-resume-worker-guard'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { useRunningTerminalCloseConfirmStore } from '@/store/slices/tabs/closing/running-terminal-close-confirm'
import { useAppStore } from '@/store'
import { closeWebRuntimeSessionTab } from '@/runtime/web-session-tabs-sync/actions/web-runtime-session-tab-lifecycle'
import { isWebRuntimeSessionActive } from '@/runtime/web-session-tabs-sync/identity/web-runtime-session-environment'
import { toHostSessionTabId } from '../../../../../shared/workspace-layout/terminal-surface-id'
import { getLatestWebSessionTabsPublicationEpoch } from '@/runtime/web-session-tabs-sync/tracking/tracking-lifecycle'
import { resolveHostSessionTabIdForWebSessionTab } from '@/runtime/web-session-tabs-sync/identity/tracking-mappings'
import { resolveTerminalCloseRoute } from '@/lib/workspace/ownership/terminal-close-route'
import {
  guardPinnedTabClose,
  isUnifiedTabPinned,
  resolvePinnedTabLabel,
  shouldConfirmPinnedTabClose
} from '@/store/slices/tabs/closing/pinned-tab-close-guard'
import type { AppState } from '@/store/types'
import type {
  TerminalTabCloseReason,
  TerminalTabRetirementPlan
} from '@/store/terminals/retirement/terminal-tab-retirement'
import {
  guardRunningTerminalClose,
  shouldConfirmRunningTerminalClose
} from './running-terminal-close-guard'
import { closeLocalTerminalTabState } from './close-local-terminal-tab-state'
import { runAsAutomaticDeselection } from '@/store/workspaces/selection/active-worktree-deselection-intent'
import { hasSplitLandingGroup } from '@/store/slices/tabs/split-landing-groups'
import { getTerminalIncarnationHandle } from './terminal-close-incarnation'
import {
  terminalTabCloseStoreReason,
  terminalTabCloseWireReason,
  type TerminalTabCloseIntent
} from './terminal-tab-close-intent'
import {
  getWorktreeTerminalTabIds,
  resolveTerminalCloseTarget,
  validatePrecomputedTerminalCloseState,
  type PrecomputedTerminalCloseState
} from './terminal-close-target'

type CloseTerminalTabOptions = {
  confirmedPrompt?: 'process' | 'worker'
  force?: boolean
  rejectPinned?: boolean
  /** PTY whose lifecycle event initiated the host close. */
  lifecyclePtyId?: string
  /** Skip modals for unattended/bulk/CLI/RPC paths and confirmed re-entry. */
  skipRunningProcessConfirm?: boolean
  captureRecentlyClosed?: boolean
  localPtyTeardownOwnedExternally?: boolean
  precomputedRetirementPlan?: TerminalTabRetirementPlan
  precomputedCloseState?: PrecomputedTerminalCloseState
  /** The PTY the caller's own action already agreed to stop; only the tab's other work asks. */
  consentedPtyId?: string
  /** Keep the worktree selected when this empties it, for a caller about to open its replacement. */
  preserveWorktreeSelection?: boolean
  beforeClose?: () => boolean
  onClosed?: () => void
  onCancel?: () => void
} & (
  | { reason: TerminalTabCloseIntent; hostCloseReason?: never }
  /** Host-only lifecycle reason; local pin guards see no reason, so this must not bypass them. */
  | { reason?: never; hostCloseReason: TerminalTabCloseReason }
)

type ClosingTerminalTab = {
  state: AppState
  worktreeId: string
  terminalTabId: string
  options: CloseTerminalTabOptions
}

/** Every caller declares its intent: an undeclared close must never reach a host as the user's (#37245). */
export function closeTerminalTab(tabId: string, options: CloseTerminalTabOptions): void {
  const state = useAppStore.getState()
  const precomputedCloseState = validatePrecomputedTerminalCloseState(
    tabId,
    options.precomputedRetirementPlan,
    options.precomputedCloseState
  )
  const target = resolveTerminalCloseTarget(state, tabId, precomputedCloseState)
  if (!target) {
    finishCloseOfMissingTab(state, tabId, options)
    return
  }
  const { worktreeId, terminalTabId } = target
  const closing: ClosingTerminalTab = { state, worktreeId, terminalTabId, options }
  // Unrouted closes still prune and record locally; unproven-host PTY teardown fails closed independently.
  const worktreeRoute = precomputedCloseState
    ? null
    : resolveTerminalCloseRoute(state, worktreeId, terminalTabId)

  if (
    options.reason === 'user' &&
    !options.rejectPinned &&
    !options.precomputedRetirementPlan &&
    (!options.skipRunningProcessConfirm || options.confirmedPrompt !== undefined)
  ) {
    const worker = workerCloseDecision(
      state,
      terminalTabId,
      undefined,
      worktreeRoute?.runtimeEnvironmentId
        ? toRuntimeExecutionHostId(worktreeRoute.runtimeEnvironmentId)
        : undefined
    )
    if (worker === 'keep') {
      toast.info(
        translate(
          'terminal.close.workerSplit',
          'This tab has a worker · close its panes one at a time'
        ),
        { id: 'worker-split-close' }
      )
      options.onCancel?.()
      return
    }
    if (options.confirmedPrompt === 'worker' && !worker) {
      options.onCancel?.()
      return
    }
    if (worker === 'ask' && options.confirmedPrompt !== 'worker') {
      useRunningTerminalCloseConfirmStore.getState().requestRunningTerminalCloseConfirm({
        terminalTabId,
        worktreeId,
        copyKind: 'worker',
        onCancel: options.onCancel,
        onConfirm: () =>
          closeTerminalTab(tabId, { ...options, force: true, confirmedPrompt: 'worker' })
      })
      return
    }
  }

  const pinnedClose = checkPinnedClose(closing, () =>
    closeTerminalTab(tabId, { ...options, force: true })
  )
  if (pinnedClose === 'stopped') {
    return
  }

  // Guard before web routing so X, middle-click, menu, keyboard and host-backed closes share running-process policy (#10142).
  if (shouldConfirmRunningTerminalClose(options)) {
    guardRunningTerminalClose({
      terminalTabId,
      worktreeId,
      ...(options.consentedPtyId ? { consentedPtyId: options.consentedPtyId } : {}),
      // Re-enter after consent to revalidate pinned, route, and precomputed state against the latest store.
      onClose: () =>
        closeTerminalTab(tabId, {
          ...options,
          skipRunningProcessConfirm: true,
          confirmedPrompt: 'process'
        }),
      ...(options.onCancel ? { onCancel: options.onCancel } : {})
    })
    return
  }

  if (options.beforeClose && !options.beforeClose()) {
    options.onCancel?.()
    return
  }

  const runtimeEnvironmentId = worktreeRoute?.runtimeEnvironmentId ?? null
  if (runtimeEnvironmentId && isWebRuntimeSessionActive(runtimeEnvironmentId)) {
    if (options.reason === 'pty-exit') {
      // Why: stream exit is not host-tab closure; the HUB snapshot decides whether reconnect restores or removes this tab.
      return
    }
    closeHostOwnedTab(closing, runtimeEnvironmentId, pinnedClose === 'consented')
  } else {
    closeTabOwnedByThisWindow(closing, precomputedCloseState)
  }
  options.onClosed?.()
}

function finishCloseOfMissingTab(
  state: AppState,
  tabId: string,
  options: CloseTerminalTabOptions
): void {
  const storeReason = terminalTabCloseStoreReason(options.reason ?? options.hostCloseReason)
  if (storeReason !== 'pty-exit') {
    // Why: late explicit cleanup must still revoke tab-scoped resume authority after PTY exit removed the row.
    state.closeTab(tabId, { reason: storeReason, ...ptyTeardownOptions(options) })
  }
  options.onClosed?.()
}

/** 'stopped' means the pin refused the close or is asking; `closeAfterConsent` runs on a yes. */
function checkPinnedClose(
  { state, worktreeId, terminalTabId, options }: ClosingTerminalTab,
  closeAfterConsent: () => void
): 'not-pinned' | 'consented' | 'stopped' {
  // Pinned confirmation re-enters with force; ordinary closes must wait for consent.
  if (
    options.reason === 'pty-exit' ||
    options.force ||
    !isUnifiedTabPinned(state, worktreeId, terminalTabId)
  ) {
    return 'not-pinned'
  }
  // Unattended lifecycle callers cannot wait on a modal; reject pinned closes without bypassing consent.
  if (options.rejectPinned) {
    options.onCancel?.()
    return 'stopped'
  }
  // Disabling pin prompts must not bypass running-process confirmation for busy pinned tabs (#10142).
  if (shouldConfirmPinnedTabClose(state)) {
    guardPinnedTabClose({
      isPinned: true,
      tabLabel: resolvePinnedTabLabel(state, worktreeId, terminalTabId),
      onClose: closeAfterConsent,
      ...(options.onCancel ? { onCancel: options.onCancel } : {})
    })
    return 'stopped'
  }
  // Why: with the pin prompt turned off, the close itself is the user's consent.
  return 'consented'
}

function closeHostOwnedTab(
  { worktreeId, terminalTabId, options }: ClosingTerminalTab,
  runtimeEnvironmentId: string,
  pinnedCloseConsented: boolean
): void {
  const intent = options.reason ?? options.hostCloseReason
  // Send closes to the authoritative host even for unmapped/plain-UUID IDs, or its next snapshot resurrects the tab; unknown local IDs safely no-op there.
  const hostBackedTabId =
    resolveHostSessionTabIdForWebSessionTab({
      environmentId: runtimeEnvironmentId,
      worktreeId,
      tabId: terminalTabId
    }) ?? toHostSessionTabId(terminalTabId)
  const wireReason = terminalTabCloseWireReason(intent)
  const lifecycleTerminalHandle =
    wireReason === 'user'
      ? null
      : getTerminalIncarnationHandle(options.lifecyclePtyId ?? '', runtimeEnvironmentId)
  const publicationEpoch =
    wireReason === 'user'
      ? null
      : getLatestWebSessionTabsPublicationEpoch(runtimeEnvironmentId, worktreeId)
  // Prune local mirrors while awaiting the host snapshot so close feels immediate.
  closeLocalTerminalTabState(terminalTabId, {
    // A host-only lifecycle reason leaves the local close untagged; the host adjudicates the PTY.
    reason: options.reason === undefined ? undefined : terminalTabCloseStoreReason(intent),
    remoteCloseOwnedByHost: true,
    ...localCloseOptions(options)
  })
  void closeWebRuntimeSessionTab({
    worktreeId,
    tabId: hostBackedTabId,
    environmentId: runtimeEnvironmentId,
    // Bind lifecycle evidence to the exact observed host publication and terminal incarnation.
    reason: wireReason,
    ...(wireReason !== 'user'
      ? {
          publicationEpoch,
          terminalHandle: lifecycleTerminalHandle
        }
      : // Why: a confirmed pinned close (this window's prompt, a phone's, or the prompt turned off).
        options.force || pinnedCloseConsented
        ? { force: true }
        : {})
  })
}

function closeTabOwnedByThisWindow(
  closing: ClosingTerminalTab,
  precomputedCloseState: PrecomputedTerminalCloseState | undefined
): void {
  const { state, worktreeId, terminalTabId, options } = closing
  const storeReason = terminalTabCloseStoreReason(options.reason ?? options.hostCloseReason)
  const terminalTabIds = precomputedCloseState ? [] : getWorktreeTerminalTabIds(state, worktreeId)
  const terminalCountBeforeClose =
    precomputedCloseState?.terminalCountBeforeClose ?? terminalTabIds.length
  if (terminalCountBeforeClose > 1) {
    const currentIndex = terminalTabIds.indexOf(terminalTabId)
    activateNeighborTerminal(
      closing,
      precomputedCloseState
        ? precomputedCloseState.nextTerminalTabId
        : (terminalTabIds[currentIndex + 1] ?? terminalTabIds[currentIndex - 1])
    )
  }

  // Proven lifecycle callers retain the old address after pane exit cleared its layout binding.
  const exitedNotice =
    storeReason === 'pty-exit' && options.lifecyclePtyId
      ? getTerminalNoticeLifetime(options.lifecyclePtyId)
      : undefined
  closeLocalTerminalTabState(terminalTabId, { reason: storeReason, ...localCloseOptions(options) })
  if (exitedNotice) {
    retireTerminalNoticeLifetime(exitedNotice)
  }
  if (
    !options.preserveWorktreeSelection &&
    terminalCountBeforeClose <= 1 &&
    state.activeWorktreeId === worktreeId
  ) {
    selectSurfaceAfterLastTerminal(worktreeId, options.reason === 'pty-exit')
  }
}

function activateNeighborTerminal(
  { state, worktreeId, terminalTabId }: ClosingTerminalTab,
  nextTabId: string | null | undefined
): void {
  // closeUnifiedTab owns MRU/neighbor repair across all tab types; terminal-only preselection would overwrite it.
  const hasUnifiedRow = (state.unifiedTabsByWorktree?.[worktreeId] ?? []).some(
    (tab) =>
      tab.contentType === 'terminal' && (tab.entityId === terminalTabId || tab.id === terminalTabId)
  )
  if (
    !hasUnifiedRow &&
    state.activeWorktreeId === worktreeId &&
    terminalTabId === state.activeTabId &&
    nextTabId
  ) {
    state.setActiveTab(nextTabId)
  }
}

/** Shows the workspace's next file or browser tab, or deselects a workspace left with nothing. */
function selectSurfaceAfterLastTerminal(worktreeId: string, closedByPtyExit: boolean): void {
  // Re-read after closeUnifiedTab repairs/deactivates the surface; stale state must not clobber it.
  const current = useAppStore.getState()
  if (current.activeWorktreeId !== worktreeId) {
    return
  }
  // Only unified renderable count includes agent-session/simulator tabs when proving the worktree empty.
  const { renderableTabCount } = current.reconcileWorktreeTabModel(worktreeId)
  if (renderableTabCount !== 0 || hasSplitLandingGroup(current, worktreeId)) {
    return
  }
  const worktreeFile = current.openFiles.find((f) => f.worktreeId === worktreeId)
  if (worktreeFile) {
    current.setActiveFile(worktreeFile.id)
    current.setActiveTabType('editor', worktreeId)
    return
  }
  const browserTab = (current.browserTabsByWorktree?.[worktreeId] ?? [])[0]
  if (browserTab) {
    current.setActiveBrowserTab(browserTab.id)
    current.setActiveTabType('browser', worktreeId)
  } else if (closedByPtyExit) {
    runAsAutomaticDeselection(() => current.setActiveWorktree(null))
  } else {
    current.setActiveWorktree(null)
  }
}

function localCloseOptions(options: CloseTerminalTabOptions) {
  return {
    ...(options.captureRecentlyClosed !== undefined
      ? { captureRecentlyClosed: options.captureRecentlyClosed }
      : {}),
    ...(options.preserveWorktreeSelection ? { preserveWorktreeSelection: true } : {}),
    ...ptyTeardownOptions(options)
  }
}

function ptyTeardownOptions(options: CloseTerminalTabOptions) {
  return {
    ...(options.localPtyTeardownOwnedExternally ? { localPtyTeardownOwnedExternally: true } : {}),
    ...(options.precomputedRetirementPlan
      ? { precomputedRetirementPlan: options.precomputedRetirementPlan }
      : {})
  }
}
