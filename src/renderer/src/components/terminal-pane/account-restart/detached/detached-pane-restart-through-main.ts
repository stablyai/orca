// An unmounted pane main starts restarts in main, as its mounted Restart does; the window never spawns its replacement.
import { notifyCodexPaneBoundForStaleSweep } from '@/lib/agent-session/accounts/codex/codex-stale-pane-sweep'
import { useAppStore } from '@/store/index'
import { sendLayoutApply } from '@/runtime/workspace-layout/commands/layout-apply-send'
import {
  CODEX_WINDOWS_RESTART_UNAVAILABLE,
  notifyWindowsCodexRestartKeptOldAccount
} from '@/lib/agent-session/accounts/windows-codex-restart-refusal'
import { watchLayoutFrames } from '@/runtime/workspace-layout/frames/layout-frame-position'
import { layoutFrameTerminalTab } from '@/runtime/workspace-layout/frames/layout-frame-terminal-panes'
import { paneStartOwner } from '@/store/terminals/tabs/creation/pane-start-owner'
import { tabStartRunsInMain } from '@/store/terminals/tabs/creation/window-tab-start-in-main'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { releaseReplacedCodexPanePty } from './detached-pane-restart-pty-release'
import type { AccountRestartAgent } from '@/store/terminals/terminal-contracts'
import type { AppState } from '@/store/types'
import type { LayoutCommandResult } from '#shared/workspace-layout/workspace-layout-command-types'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'

/** Main's start can land well after its reply; stop waiting to adopt it after this long. */
const ADOPT_REPLACEMENT_TIMEOUT_MS = 60_000

/** The mounted pane's rule (`mainStartsLocalPane`), read from the tab's facts without a session. */
export function mainRestartsDetachedPane(
  state: AppState,
  tab: TerminalTab,
  leafId: string
): boolean {
  const owner = paneStartOwner(makePaneKey(tab.id, leafId))
  if (owner === 'window') {
    return false
  }
  if (owner === 'main') {
    return true
  }
  // Main's restart does not carry a saved shell: such a pane keeps the window's start.
  return tab.shellOverride === undefined && tabStartRunsInMain(state, tab, null)
}

/**
 * For a pane main holds and starts: main stops its terminal (labelled replaced, so the pane
 * stays) and starts it again through its per-pane starter, and the window adopts the new
 * terminal once main's frames bind it. Resolves true when main took or refused the restart
 * (`onRefused` then reopens the prompt); false leaves the window's own spawn, as before.
 */
export async function restartsDetachedPaneInMain(
  state: AppState,
  tab: TerminalTab,
  leafId: string,
  replacedPtyId: string,
  onRefused: () => void,
  agent?: AccountRestartAgent
): Promise<boolean> {
  if (!mainRestartsDetachedPane(state, tab, leafId)) {
    return false
  }
  const launchAgent = agent === 'codex' || agent === 'antigravity' ? agent : undefined
  const outcome = await new Promise<LayoutCommandResult | 'refused' | null>((resolve, reject) => {
    const sent = sendLayoutApply(
      useAppStore.getState(),
      tab.worktreeId,
      {
        type: 'restartPane',
        tabId: tab.id,
        paneKey: makePaneKey(tab.id, leafId),
        ...(launchAgent ? { launchAgent } : {})
      },
      {
        apply: resolve,
        asToday: () => resolve(null),
        refused: (code) =>
          code.startsWith(CODEX_WINDOWS_RESTART_UNAVAILABLE)
            ? reject(new Error(code))
            : resolve('refused')
      }
    )
    if (!sent) {
      resolve(null)
    }
  })
  if (outcome === 'refused') {
    onRefused()
  } else if (outcome) {
    releaseReplacedCodexPanePty(replacedPtyId)
    useAppStore.getState().clearCodexRestartNotice(replacedPtyId)
    adoptMainReplacement(tab, leafId, replacedPtyId, agent === 'codex' ? outcome : null)
  }
  return outcome !== null
}

/** Keeps the tab's terminal ids naming main's replacement, as the window's own restart did. */
function adoptMainReplacement(
  { worktreeId, id: tabId }: TerminalTab,
  leafId: string,
  replacedPtyId: string,
  outcome: LayoutCommandResult | null
): void {
  const adopt = (): boolean => {
    const pane = layoutFrameTerminalTab(worktreeId, tabId)?.terminal?.panes?.find(
      (candidate) => candidate.leafId === leafId
    )
    if (!pane) {
      return true
    }
    if (!pane.ptyId || pane.ptyId === replacedPtyId || pane.status) {
      return false
    }
    const store = useAppStore.getState()
    if ((store.ptyIdsByTabId[tabId] ?? []).includes(replacedPtyId)) {
      store.updateTabPtyId(tabId, pane.ptyId, replacedPtyId)
    }
    // Rebinding migrates the old notice onto the replacement.
    useAppStore.getState().clearCodexRestartNotice(pane.ptyId)
    if (outcome) {
      notifyCodexPaneBoundForStaleSweep(pane.ptyId)
    }
    if (outcome?.keptOldAccount && pane.ptyId === outcome.ptyId) {
      void notifyWindowsCodexRestartKeptOldAccount(pane.ptyId)
    }
    return true
  }
  if (adopt()) {
    return
  }
  const stop = watchLayoutFrames(() => {
    const done = adopt()
    if (done) {
      clearTimeout(timer)
    }
    return done
  })
  const timer = setTimeout(stop, ADOPT_REPLACEMENT_TIMEOUT_MS)
}
