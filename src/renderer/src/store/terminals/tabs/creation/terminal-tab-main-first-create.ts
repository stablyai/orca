// Main-first terminal tab creation: send to main without drawing ahead so main's frame is the one store write and commit.

import { warnIfZCodeCannotOpenSession } from '@/components/terminal-pane/provider-notices/zcode-capability/zcode-missing-tui-notice'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { sendLayoutApply } from '@/runtime/workspace-layout/commands/layout-apply-send'
import { layoutFramesFlowing } from '@/runtime/workspace-layout/frames/layout-frame-position'
import { layoutFrameTerminalTab } from '@/runtime/workspace-layout/frames/layout-frame-terminal-panes'
import { framesDrawWorkspace } from '@/runtime/workspace-layout/frames/workspace-layout-frame-drawn-workspaces'
import {
  expectCreatedTabSelection,
  registerPendingCreatedTab
} from '@/runtime/workspace-layout/intents/layout-owner-pane-intents'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { terminalTabOwnHostId } from '../../../../../../shared/workspace-layout/editor-tabs/workspace-layout-tab-host'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import type { CommandOf } from '../../../../../../shared/workspace-layout/workspace-layout-command-types'
import type { AppState } from '../../../types'
import { recordTerminalTabCloseThroughLayoutOwner } from '../../retirement/terminal-tab-close-layout-owner'
import {
  forgetPaneStartOwnersForTab,
  settlePaneStartOwner,
  startPaneAtFirstConnect
} from './pane-start-owner'
import {
  buildMainFirstTerminalTabCreateCommand,
  buildSplitTerminalTabCreateCommand,
  buildTerminalTabDraft,
  canCreateTabMainFirst,
  focusedSelectionKey,
  type CreateTabOptions,
  type ReservedTerminalTabIds
} from './terminal-tab-draft'
import {
  askMainToStartWindowTab,
  createWindowTabInMain,
  windowStartsWindowTab,
  windowTabStartsAtFirstConnect,
  windowTabStartsInMain
} from './window-tab-start-in-main'

/** True when local main's frame stream is open and already draws this workspace. */
export function canCreateTerminalTabThroughLocalFrames(
  state: AppState,
  worktreeId: string
): boolean {
  return layoutFramesFlowing() && framesDrawWorkspace(state)(worktreeId)
}

/** Send a main-first terminal create without drawing ahead or holding tabs; main's frame is the one commit. */
export function createTerminalTabInLayoutOwner(
  state: AppState,
  command: CommandOf<'createTerminalTab'> & { tabId: string; leafId: string },
  options: {
    tab: TerminalTab
    store: Parameters<typeof createWindowTabInMain>[0]
    /** When set, the frame flush activates the tab in the same store write if selection still matches. */
    activateSelectionAtSend?: string
    onShown: () => void
    onApplied?: () => void
    drawHere: () => void
  }
): boolean {
  if (layoutFrameTerminalTab(command.workspace, command.tabId)) {
    return false
  }
  const { workspace, ...rest } = command
  const startsInMain =
    // A paired server runs this tab's terminal: the window's pane starts it there.
    !command.creation?.executionHostId &&
    runtimeEnvironmentIdUnlessTwin(state, workspace) === null &&
    windowTabStartsInMain(state, options.tab)
  const atFirstConnect = startsInMain && windowTabStartsAtFirstConnect(state, options.tab)
  if (startsInMain) {
    askMainToStartWindowTab(workspace, command.tabId, command.leafId, undefined)
  }
  const windowStarts = (): void => {
    if (startsInMain) {
      windowStartsWindowTab(options.tab, command.leafId, undefined)
    }
  }
  const forgetSelection =
    options.activateSelectionAtSend !== undefined
      ? expectCreatedTabSelection({
          worktreeId: workspace,
          tabId: command.tabId,
          selection: options.activateSelectionAtSend
        })
      : () => {}
  const settlePending = registerPendingCreatedTab(workspace, command.tabId)
  let shown = false
  const show = (): void => {
    if (shown) {
      return
    }
    shown = true
    settlePending('main')
    options.onShown()
  }
  const sent = sendLayoutApply(state, workspace, rest, {
    apply: () => {
      forgetSelection()
      if (atFirstConnect) {
        startPaneAtFirstConnect(makePaneKey(command.tabId, command.leafId))
      }
      show()
      options.onApplied?.()
    },
    // Main's frame draws and activates the tab in one flush; focus it then, not after main's disk write.
    framed: {
      shows: () => layoutFrameTerminalTab(command.workspace, command.tabId) !== undefined,
      act: show
    },
    // Twin fallback: main refused `host_not_owned`, so the window draws and starts the tab locally.
    asToday: () => {
      forgetSelection()
      windowStarts()
      options.drawHere()
      settlePending('local')
    },
    // Explicit refusal wrote nothing; call_failed may have written/started in main, so close it and keep the latch from letting a pane spawn a second terminal.
    refused: (code) => {
      forgetSelection()
      settlePending('dropped')
      if (code === 'call_failed') {
        if (startsInMain) {
          settlePaneStartOwner(makePaneKey(command.tabId, command.leafId), 'main', code)
        }
        const latest = options.store.getState()
        if (latest.tabsByWorktree[workspace]?.some((entry) => entry.id === command.tabId)) {
          latest.closeTab(command.tabId, { reason: 'cleanup' })
        } else {
          recordTerminalTabCloseThroughLayoutOwner(latest, workspace, command.tabId, 'cleanup')
        }
        return
      }
      if (startsInMain) {
        forgetPaneStartOwnersForTab(command.tabId)
      }
    },
    ...(startsInMain && !atFirstConnect
      ? { call: () => createWindowTabInMain(options.store, options.tab, command, undefined) }
      : {})
  })
  if (!sent) {
    forgetSelection()
    // Caller draws locally right after returning false; clear synchronously and settle local so immediate mutations aren't dropped.
    settlePending('local', true)
    windowStarts()
  }
  return sent
}

/** Try creating a terminal tab main-first; returns the drafted tab when sent, or null to draw locally. */
export function tryCreateTerminalTabMainFirst(args: {
  get: () => AppState
  worktreeId: string
  targetGroupId: string | undefined
  shellOverride: string | undefined
  options: CreateTabOptions
  splitGroupId: string | undefined
  shouldActivate: boolean
  focusIfActive: (tabId: string) => void
  recordInteractions: () => void
  drawHere: (recordInMain: boolean, reserved?: ReservedTerminalTabIds) => TerminalTab
}): TerminalTab | null {
  const {
    get,
    worktreeId,
    targetGroupId,
    shellOverride,
    options,
    splitGroupId,
    shouldActivate,
    focusIfActive,
    recordInteractions,
    drawHere
  } = args
  if (!canCreateTabMainFirst(options)) {
    return null
  }
  const state = get()
  const split = options?.split
  const isSplit = Boolean(split && splitGroupId)
  if (!isSplit && !canCreateTerminalTabThroughLocalFrames(state, worktreeId)) {
    return null
  }
  const draft = buildTerminalTabDraft(state, worktreeId, shellOverride, options)
  const built =
    split && splitGroupId
      ? buildSplitTerminalTabCreateCommand(
          state,
          worktreeId,
          split,
          splitGroupId,
          draft,
          options?.viewMode
        )
      : draft.orphanTerminalIds.size === 0
        ? buildMainFirstTerminalTabCreateCommand(state, worktreeId, targetGroupId, draft, options)
        : null
  if (!built) {
    return null
  }
  const ownHostId = terminalTabOwnHostId(worktreeId, options?.executionFacts?.hostId)
  const command = ownHostId
    ? { ...built, creation: { ...built.creation, executionHostId: ownHostId } }
    : built
  if (options?.launchAgent === 'zcode') {
    void warnIfZCodeCannotOpenSession()
  }
  const reserved = { id: draft.tab.id, initialLeafId: draft.initialLeafId }
  const selectionAtSend = shouldActivate ? focusedSelectionKey(state, worktreeId) : undefined
  if (
    createTerminalTabInLayoutOwner(state, command, {
      tab: draft.tab,
      store: { getState: get },
      activateSelectionAtSend: selectionAtSend,
      onShown: () => focusIfActive(draft.tab.id),
      onApplied: () => recordInteractions(),
      drawHere: () => {
        drawHere(false, reserved)
        focusIfActive(draft.tab.id)
      }
    })
  ) {
    return draft.tab
  }
  return drawHere(true, reserved)
}
