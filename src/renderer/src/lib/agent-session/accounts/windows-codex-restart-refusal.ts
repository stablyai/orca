import { useAppStore } from '@/store/index'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import { collectLeafIds } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { isForeignMachineCodexPtyId } from './codex-pane-selection-lane'
import { suppressCodexPaneStaleSweepForKeptOldAccount } from './codex/codex-stale-pane-sweep'
import { resolveCodexRestartPromptAccountLabel } from './codex/codex-session-restart'
import { toast } from 'sonner'
import { INLINE_ACTION_CLASS_NAMES } from '@/components/ui/sonner'
import { translate } from '@/i18n/i18n'
import type { ConnectPanePtySession } from '@/components/terminal-pane/pty-connection/connect-pane-pty-session'

export const CODEX_WINDOWS_RESTART_UNAVAILABLE = 'codex_windows_shared_history_restart_unavailable'
export const CODEX_WINDOWS_RESTART_KEPT_RUNNING = `${CODEX_WINDOWS_RESTART_UNAVAILABLE}:kept`

const RESTART_TOAST_ID = 'codex-restart-shared-windows-history'
const RESTART_STARTUP_KEYS = (
  'command commandDelivery startupCommandDelivery launchConfig resumeProviderSession ' +
  'resumeOrigin launchToken launchAgent agentLaunch freshAgentLaunch'
).split(' ')

type KeptCodexRestartSession = {
  userRestart?: boolean
  disposed?: boolean
  transportStreamGeneration?: number
  paneStartup?: unknown
  pendingStartupCommand?: unknown
  pane: { leafId: string }
  tabGeneration?: number
  transportOptions?: Record<string, unknown>
  deps: {
    worktreeId: string
    tabId: string
    consumeSuppressedPtyExit: (ptyId: string) => boolean
    updateTabPtyId: (tabId: string, ptyId: string) => void
  }
}

function isPtyOpenInStore(ptyId: string): boolean {
  const state = useAppStore.getState()
  for (const [, tabs] of ownWorkspaceEntries(state.tabsByWorktree ?? {})) {
    for (const tab of tabs) {
      const leafPtyIds = state.terminalLayoutsByTabId?.[tab.id]?.ptyIdsByLeafId
      if (
        tab.ptyId === ptyId ||
        (state.ptyIdsByTabId?.[tab.id] ?? []).includes(ptyId) ||
        (leafPtyIds !== undefined && Object.values(leafPtyIds).includes(ptyId))
      ) {
        return true
      }
    }
  }
  return false
}

async function restoreStaleCodexRestartNotice(ptyId: string): Promise<boolean> {
  const api = window.api.codexAccounts
  const pane = (await api?.listStalePanes?.({ ptyIds: [ptyId] }).catch(() => null))?.find(
    (candidate) => candidate.ptyId === ptyId
  )
  if (!pane) {
    return false
  }
  const emptyLanes: Record<string, string> = {}
  const [accountRoster, recordedLanes] = await Promise.all([
    api?.list?.().catch(() => null),
    typeof api?.listRecordedPaneLanes === 'function'
      ? api.listRecordedPaneLanes({ ptyIds: [ptyId] }).catch(() => emptyLanes)
      : Promise.resolve(emptyLanes)
  ])
  const accounts = accountRoster?.accounts ?? []
  if (!isPtyOpenInStore(ptyId)) {
    return false
  }
  const label = (id: string | null) => resolveCodexRestartPromptAccountLabel(accounts, id)
  const laneKey = recordedLanes?.[ptyId]
  useAppStore.getState().markCodexRestartNotices([
    {
      ptyId: pane.ptyId,
      previousAccountLabel: label(pane.launchAccountId),
      nextAccountLabel: label(pane.activeAccountId),
      previousAccountId: pane.launchAccountId,
      nextAccountId: pane.activeAccountId,
      ...(laneKey ? { laneKey } : {})
    }
  ])
  return true
}

export function notifyWindowsCodexRestartKeptOldAccount(
  ptyId: string,
  agent: unknown = 'codex',
  keptOldAccount = false,
  answeredAccountId?: string | null
): boolean {
  if (
    keptOldAccount !== true ||
    agent !== 'codex' ||
    getRendererAppPlatform() !== 'win32' ||
    isForeignMachineCodexPtyId(ptyId) ||
    useAppStore.getState().settings?.codexShareHistoryAcrossAccounts === false ||
    !isPtyOpenInStore(ptyId)
  ) {
    return false
  }
  toast.error(windowsCodexRestartRefusalText(), {
    id: RESTART_TOAST_ID,
    classNames: INLINE_ACTION_CLASS_NAMES,
    action: {
      label: translate('terminal.codexRestart.tryAgain', 'Try again'),
      onClick: () => {
        if (isPtyOpenInStore(ptyId)) {
          useAppStore.getState().queuePaneAccountRestarts([ptyId], 'codex')
        }
      }
    }
  })
  suppressCodexPaneStaleSweepForKeptOldAccount(ptyId, answeredAccountId)
  return true
}

export function notifyKeptOldAccount(
  ptyId: string,
  keptOldAccount: boolean,
  startup: { agent?: unknown; launchAgent?: unknown } | null | undefined,
  session: {
    transportOptions?: { launchAgent?: unknown }
    codexRestartTargetAccountId?: string | null
  }
): boolean {
  return notifyWindowsCodexRestartKeptOldAccount(
    ptyId,
    startup?.agent ?? startup?.launchAgent ?? session.transportOptions?.launchAgent,
    keptOldAccount,
    session.codexRestartTargetAccountId
  )
}

export function showWindowsCodexRestartRefusal(ptyId: string): true {
  const state = useAppStore.getState()
  if (state.codexRestartNoticeByPtyId[ptyId]) {
    state.reopenCodexRestartPrompt(ptyId)
  } else {
    void restoreStaleCodexRestartNotice(ptyId)
  }
  toast.error(windowsCodexRestartRefusalText(), { id: RESTART_TOAST_ID })
  return true
}

export function windowsCodexRestartRefusalText(t = translate): string {
  return t(
    'terminal.codexRestart.sharedWindowsHistory',
    'Orca can’t safely restart Codex with shared history on Windows. Try Restart again, or open a new Codex pane on the selected account.'
  )
}

export function readWindowsCodexRestartRefusal(error: string): string | null {
  return error.includes(CODEX_WINDOWS_RESTART_UNAVAILABLE) ? windowsCodexRestartRefusalText() : null
}

export function isWindowsCodexRestartKeptRunning(error: string): boolean {
  return error.includes(CODEX_WINDOWS_RESTART_KEPT_RUNNING)
}

export function handleWindowsCodexRestartError(
  message: string,
  claimedReplacedPtyId: string | null,
  session: ConnectPanePtySession,
  onKept: () => void
): boolean {
  if (claimedReplacedPtyId && isWindowsCodexRestartKeptRunning(message)) {
    onKept()
    return true
  }
  const refusal = readWindowsCodexRestartRefusal(message)
  if (refusal) {
    // Remounting after a refused restart would open a fresh shell in this pane.
    session.settlePaneAttachAttempt('failed')
    session.reportError(refusal)
    return true
  }
  session.reportError(message)
  return false
}

export function settleKeptWindowsCodexRestartPty(
  keptPtyId: string,
  session: KeptCodexRestartSession,
  attemptGeneration: number,
  cleanup: () => void,
  // Caller-supplied so the terminal reattach graph stays in the lazy terminal chunk.
  reattachMounted: () => void
): string | null {
  session.userRestart = false
  cleanup()
  session.deps.consumeSuppressedPtyExit(keptPtyId)
  showWindowsCodexRestartRefusal(keptPtyId)
  if (!session.disposed && attemptGeneration === session.transportStreamGeneration) {
    session.paneStartup = session.pendingStartupCommand = null
    for (const key of session.transportOptions ? RESTART_STARTUP_KEYS : []) {
      session.transportOptions![key] = undefined
    }
    reattachMounted()
    return null
  }
  const state = useAppStore.getState()
  const { worktreeId, tabId } = session.deps
  const tab = state.tabsByWorktree[worktreeId]?.find((t) => t.id === tabId)
  const layout = state.terminalLayoutsByTabId[tabId]
  const leafUnbound = !layout?.ptyIdsByLeafId?.[session.pane.leafId]
  const leafOpen = layout?.root
    ? collectLeafIds(layout.root).includes(session.pane.leafId) && leafUnbound
    : leafUnbound && !tab?.ptyId
  if (tab && (tab.generation ?? 0) === (session.tabGeneration ?? 0) && leafOpen) {
    session.deps.updateTabPtyId(tabId, keptPtyId)
    state.replaceTerminalLayoutPanePtyId?.(tabId, session.pane.leafId, keptPtyId)
    return keptPtyId
  }
  // Pane closed or rebound while the refusal was in flight; stop the kept PTY so it cannot orphan.
  void window.api.pty.kill(keptPtyId, { replaced: true }).catch(() => {})
  return null
}
