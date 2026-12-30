import {
  forgetMailWakeLaunchToken,
  rememberMailWakeLaunchToken
} from '@/lib/agent-session/resume/sleeping-agent-wake-requests'
import { createRuntimeFilePositionQueue } from './runtime-file-position'
import { applyClosedTerminalLeafNotice } from '@/components/terminal-pane/layout/close/closed-terminal-leaf-notice'
import { terminalTreeHasLeaf } from '#shared/workspace-layout/terminal-surfaces/terminal-tab-close'
import type { ConfirmedTerminal } from '#shared/workspace-layout/terminal-surfaces/terminal-surface-close-target'
import {
  collectLeafPtyIds,
  collectTabPtyIds
} from '@/components/terminal/tab-lifecycle/terminal-close-ptys'
import { closeTerminalTab } from '@/components/terminal/tab-lifecycle/terminal-tab-actions'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { followWorkspaceSleep } from '@/components/sidebar/workspace-actions/sleep/workspace-sleep-follower'
import { createProjectMovePauseFollower } from '@/components/sidebar/workspace-actions/sleep/project-move-pause-follower'
import { followWslMoveTypingLock } from '@/components/wsl-move/wsl-move-typing-lock'
import { buildWorkspaceSessionPayload } from '@/lib/workspace/persistence/workspace-session'
import { persistWorkspaceSessionByHost } from '@/lib/workspace/persistence/workspace-session-host-persistence'
import { revealWorkspaceSurface } from '@/lib/workspace/activation/workspace-surface-reveal'
import { selectFloatingWorkspacePanelVisible } from '@/store/workspaces/floating/floating-workspace-panel-selector'
import { isFloatingWorkspaceId } from '../../../../../shared/workspace/identity/floating-workspace-worktree'
import { useAppStore } from '@/store/index'
import {
  afterLayoutFrame,
  layoutFramesFlowing
} from '@/runtime/workspace-layout/frames/layout-frame-position'
import { framesDrawWorkspace } from '@/runtime/workspace-layout/frames/workspace-layout-frame-drawn-workspaces'
import type { RuntimeEditorTabReveal } from '../../../../../shared/file-access/runtime-editor-file-open'
import type { AppState } from '@/store/types'
import type { EditorTabSelection } from '@/store/slices/editor/types/open-file'
import {
  navigationTargetsHost,
  type RuntimeNavigationTarget
} from '../../../../../shared/remote-runtime/session-graph/runtime-navigation'

function stillShowsTerminal(
  tabId: string,
  confirmed: ConfirmedTerminal,
  wholeTab: boolean
): boolean {
  const state = useAppStore.getState()
  const { worktreeId, leafId, ptyId } = confirmed
  const layout = state.terminalLayoutsByTabId[tabId]
  if (
    !state.tabsByWorktree[worktreeId]?.some((tab) => tab.id === tabId) ||
    !layout ||
    (layout.ptyIdsByLeafId?.[leafId] ?? null) !== ptyId ||
    !terminalTreeHasLeaf(layout.root, leafId) ||
    (wholeTab && layout.root?.type !== 'leaf')
  ) {
    return false
  }
  const ptys = wholeTab ? collectTabPtyIds(state, tabId) : collectLeafPtyIds(state, tabId, leafId)
  return ptyId === null ? ptys.length === 0 : ptys.length === 1 && ptys[0] === ptyId
}

// A non-host target only adds the tab: this window's selection in that workspace, viewed or not, is
// its own person's. files.open always names a target, so absence is only legacy switching.
function openRuntimeEditorTab(
  worktreeId: string,
  navigation: RuntimeNavigationTarget | undefined,
  open: (store: AppState, selection: EditorTabSelection) => void
): void {
  const store = useAppStore.getState()
  if (navigation !== undefined && !navigationTargetsHost(navigation)) {
    open(store, 'none')
    return
  }
  revealWorkspaceSurface(store, worktreeId)
  open(store, 'focus')
  store.setActiveTabType('editor', worktreeId)
}

/** Show only if the window currently draws main’s editor tab. */
function showMainEditorTab(
  { worktreeId, tabId, navigation, position }: RuntimeEditorTabReveal,
  positionFile: ReturnType<typeof createRuntimeFilePositionQueue>
): boolean {
  const tab = useAppStore
    .getState()
    .unifiedTabsByWorktree[worktreeId]?.find((entry) => entry.id === tabId)
  if (!tab) {
    return false
  }
  openRuntimeEditorTab(worktreeId, navigation, (store, selection) => {
    if (selection !== 'none') {
      store.activateTab(tabId, selection === 'background' ? { recordFocus: false } : {})
    }
    positionFile(tab.entityId, position, selection === 'focus')
  })
  return true
}

/** After first-visit group/frame hydration, show the tab unless the user left or frames stopped. */
function showOnceWorkspaceDraws({ worktreeId }: RuntimeEditorTabReveal, show: () => void): void {
  const unsubscribe = useAppStore.subscribe((state) => {
    const viewed = isFloatingWorkspaceId(worktreeId)
      ? selectFloatingWorkspacePanelVisible(state)
      : state.activeWorktreeId === worktreeId
    if (!viewed || !layoutFramesFlowing()) {
      unsubscribe()
    } else if (framesDrawWorkspace(state)(worktreeId)) {
      unsubscribe()
      // Frame sync subscribes first, so its queued flush precedes this task; before sync starts, defer display until another visit.
      queueMicrotask(show)
    }
  })
}

export function registerMobileAndTerminalCloseIpcBridge(
  unsubs: (() => void)[],
  requestSleepingAgentWake: (
    worktreeId: string,
    paneKey?: string,
    prepareOnly?: boolean
  ) => void | Promise<boolean>
): void {
  const positionFile = createRuntimeFilePositionQueue(unsubs)
  unsubs.push(
    window.api.ui.onOpenFileFromMobile(
      ({ worktreeId, filePath, relativePath, runtimeEnvironmentId, navigation, position }) => {
        const basename = relativePath.split(/[\\/]/).pop() || relativePath
        openRuntimeEditorTab(worktreeId, navigation, (store, selection) => {
          // Use File Explorer’s creation path so grouped ordering and markdown bridges stay consistent.
          const fileId = store.openFile(
            {
              filePath,
              relativePath,
              worktreeId,
              language: detectLanguage(basename),
              runtimeEnvironmentId,
              mode: 'edit'
            },
            { selection }
          )
          if (typeof fileId === 'string') {
            positionFile(fileId, position, selection === 'focus')
          } else {
            void fileId.then((id) => {
              if (id) {
                positionFile(id, position, selection === 'focus')
              }
            })
          }
        })
      }
    )
  )

  // Show main-owned tabs after their frame draws; channel stays optional for older preloads surviving reload.
  if (window.api.ui.onRevealEditorTabFromRuntime) {
    unsubs.push(
      window.api.ui.onRevealEditorTabFromRuntime((reveal) =>
        // No stream coming ('none' or ended): runs now, and an undrawn tab is left unshown.
        afterLayoutFrame(reveal.frameSeq, () => {
          if (showMainEditorTab(reveal, positionFile)) {
            return
          }
          const store = useAppStore.getState()
          const { worktreeId, navigation } = reveal
          // An undrawn workspace draws main's tabs on its first visit; a background open waits for it.
          if (
            framesDrawWorkspace(store)(worktreeId) ||
            !layoutFramesFlowing() ||
            (navigation !== undefined && !navigationTargetsHost(navigation))
          ) {
            return
          }
          revealWorkspaceSurface(store, worktreeId)
          showOnceWorkspaceDraws(reveal, () => showMainEditorTab(reveal, positionFile))
        })
      )
    )
  }

  unsubs.push(
    window.api.ui.onOpenDiffFromMobile(
      ({
        worktreeId,
        filePath,
        relativePath,
        staged,
        runtimeEnvironmentId,
        navigation,
        oldPath
      }) => {
        openRuntimeEditorTab(worktreeId, navigation, (store, selection) =>
          // Why: mobile renders diffs from metadata; the editor-local Changes shortcut would send plain markdown back to mobile.
          store.openDiff(worktreeId, filePath, relativePath, detectLanguage(relativePath), staged, {
            runtimeEnvironmentId,
            selection,
            ...(oldPath ? { oldPath } : {})
          })
        )
      }
    )
  )

  unsubs.push(
    window.api.ui.onCloseTerminal((target) => {
      if (
        target.confirmed &&
        ((target.kind === 'pane' && target.leafId !== target.confirmed.leafId) ||
          !stillShowsTerminal(target.tabId, target.confirmed, target.kind === 'tab'))
      ) {
        return
      }
      if (target.kind === 'pane') {
        applyClosedTerminalLeafNotice(target.tabId, target.leafId, 'requested', target.equalize)
      } else {
        // Why: the CLI/RPC caller is answered immediately, so it cannot wait on a modal.
        closeTerminalTab(target.tabId, {
          reason: 'requested',
          skipRunningProcessConfirm: true,
          ...(target.confirmed ? { localPtyTeardownOwnedExternally: true } : {})
        })
      }
    })
  )

  // Why: during an in-place renderer reload an older preload can linger; keep this listener additive at that seam.
  if (window.api.ui.onTerminalTabCloseRequest) {
    unsubs.push(
      window.api.ui.onTerminalTabCloseRequest(
        ({ requestId, tabId, localPtyTeardownOwnedExternally, force, confirmed }) => {
          let responded = false
          const respond = (error?: string): void => {
            if (responded) {
              return
            }
            responded = true
            window.api.ui.respondTerminalTabClose({ requestId, ...(error ? { error } : {}) })
          }
          if (confirmed && !stillShowsTerminal(tabId, confirmed, true)) {
            respond('terminal_pane_owner_changed')
            return
          }
          closeTerminalTab(tabId, {
            reason: 'requested',
            rejectPinned: true,
            ...(force ? { force: true } : {}),
            ...(localPtyTeardownOwnedExternally ? { localPtyTeardownOwnedExternally: true } : {}),
            onCancel: () => respond('terminal_tab_pinned'),
            onClosed: () => {
              void (async () => {
                const state = useAppStore.getState()
                await persistWorkspaceSessionByHost(
                  window.api.session,
                  buildWorkspaceSessionPayload(state),
                  state
                )
                respond()
              })().catch((error: unknown) => {
                respond(error instanceof Error ? error.message : 'terminal_tab_close_failed')
              })
            }
          })
        }
      )
    )
  }

  // A sleep main runs, from this window or a phone: the window hides the workspace and its panes.
  if (window.api.ui.onProjectMovePause && window.api.ui.respondProjectMovePause) {
    const movePause = createProjectMovePauseFollower(window.api.ui.respondProjectMovePause)
    unsubs.push(
      window.api.ui.onProjectMovePause((request) => {
        void movePause.request(request).catch((error: unknown) => {
          console.warn('[project-move-pause] renderer reply failed', error)
        })
      })
    )
    unsubs.push(window.api.ui.onWorkspaceSleep(movePause.follow))
  } else {
    unsubs.push(window.api.ui.onWorkspaceSleep(followWorkspaceSleep))
  }

  const { onWslMoveTypingLock, respondWslMoveTypingLock } = window.api.ui
  if (onWslMoveTypingLock && respondWslMoveTypingLock) {
    unsubs.push(
      onWslMoveTypingLock((request) => {
        void followWslMoveTypingLock(request, respondWslMoveTypingLock)
      })
    )
  }

  unsubs.push(
    window.api.ui.onResumeSleepingAgents(
      ({ worktreeId, paneKey, prepareOnly, requestId, launchToken }) => {
        if (paneKey && !prepareOnly) {
          rememberMailWakeLaunchToken(paneKey, launchToken)
        }
        // Phone opens wake sleeping agents without changing the desktop’s workspace, tab or view.
        const result = requestSleepingAgentWake(worktreeId, paneKey, prepareOnly)
        void Promise.resolve(result)
          .catch(() => false)
          .then((woke) => {
            // A wake that never reached the pane's startup must not lend its id to a later launch.
            if (paneKey && launchToken && woke !== true) {
              forgetMailWakeLaunchToken(paneKey, launchToken)
            }
            if (requestId) {
              window.api.ui.replySleepingAgentWake({ requestId, woke: woke === true })
            }
          })
      }
    )
  )
}
