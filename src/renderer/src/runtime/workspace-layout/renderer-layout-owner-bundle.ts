// Lazy-loaded bundle of switch-on (ORCA_LAYOUT_OWNER=main) renderer modules.
import { openAgentSessionTabThroughLayoutOwner } from '@/lib/agent-session/launch/pane/structured-agent-session-tab-open-through-layout-owner'
import {
  frameDrawnServerOfSimulatorTab,
  noteSimulatorTabCreatedHere,
  openingSimulatorTabId,
  openSimulatorTabThroughLayoutOwner
} from '@/lib/simulator/tabs/simulator-tab-layout-owner'
import {
  entriesWithMainOwnedView,
  forgetWindowLayoutCopies,
  patchWithMainOwnedView,
  settleWindowLayoutCopies,
  withMainOwnedView
} from '@/lib/workspace/persistence/main-owned-session-saves'
import {
  addMountedPanes,
  addParkedPanes,
  mainListsWorkspaceTerminals
} from '@/runtime/sync-runtime-graph/main-owned-terminal-list'
import {
  changedWindowWorkspaceViews,
  commitWindowViewReport
} from '@/runtime/sync-runtime-graph/window-workspace-views'
import { sendBrowserLayoutCommand } from '@/store/slices/browser/tabs/browser-layout-owner-commands'
import {
  closeBrowserTabThroughLayoutOwner,
  withDrawnBrowserPages
} from '@/store/slices/browser/tabs/browser-tab-close-through-layout-owner'
import { openBrowserTabThroughLayoutOwner } from '@/store/slices/browser/tabs/browser-tab-open-through-layout-owner'
import { renameEditorFilesThroughLayoutOwner } from '@/store/slices/editor/tabs/editor-file-rename-through-layout-owner'
import {
  closeDroppedEditorFileTabsThroughLayoutOwner,
  closeFileTabsThroughLayoutOwner
} from '@/store/slices/editor/tabs/editor-tab-close-through-layout-owner'
import {
  openEditorTabThroughLayoutOwner,
  sendReusedEditorTabToLayoutOwner
} from '@/store/slices/editor/tabs/editor-tab-open-through-layout-owner'
import { reparentRestoredEditorThroughLayoutOwner } from '@/store/slices/editor/tabs/restored-editor-move-through-layout-owner'
import { closeContentTabThroughLayoutOwner } from '@/store/slices/tabs/content-tab-close-through-layout-owner'
import { sendTabOrderToLayoutOwner } from '@/store/slices/tabs/tab-order-layout-owner'
import { recordChatPaneInLayoutOwner } from '@/store/terminals/layout/terminal-chat-pane-layout-owner'
import { recordTerminalTabCloseThroughLayoutOwner } from '@/store/terminals/retirement/terminal-tab-close-layout-owner'
import {
  recordPaneSleepThroughLayoutOwner,
  recordPaneWakeThroughLayoutOwner
} from '@/store/terminals/sleep/terminal-sleep-layout-owner'
import {
  createInitialTerminalThroughLayoutOwner,
  createSplitTerminalTabInLayoutOwner,
  recordCreatedTerminalTabInLayoutOwner,
  terminalCreationFields,
  terminalTabCreateCommand,
  withMainTerminalFacts
} from '@/store/terminals/tabs/creation/terminal-tab-create-through-layout-owner'
import { buildSplitTerminalTabCreateCommand } from '@/store/terminals/tabs/creation/terminal-tab-split-create-command'
import {
  sendRenamableTabChangeToLayoutOwner,
  sendTabChangeToLayoutOwner
} from '@/store/terminals/tabs/presentation/tab-change-through-layout-owner'
import { routeTerminalTabChangesThroughLayoutOwner } from '@/store/terminals/tabs/presentation/terminal-tab-layout-owner-actions'
import { sendEmptyGroupClosed, sendEmptyGroupCreated } from './commands/empty-group-layout-owner'
import {
  recordLayoutApplyImpl,
  sendLayoutApplyImpl,
  sendToServerMainImpl
} from './commands/layout-apply-dispatch'
import {
  dropTabThroughLayoutOwnerImpl,
  setGroupRatioThroughLayoutOwnerImpl
} from './commands/tab-group-layout-owner-dispatch'
import { useLayoutOwnerPaneTree } from '@/components/terminal-pane/layout/ownership/use-layout-owner-pane-tree'
import { framesDrawWorkspace } from './frames/workspace-layout-frame-drawn-workspaces'
import { showStartupLayoutFrames } from './frames/workspace-layout-frame-sync'
import { serverTabIdOf } from './server/server-layout-frame-ids'
import { showServerLayoutFrames } from './server/server-layout-frames'
import { followSleepingRecordsInLayoutOwner } from './sleep-records/sleeping-records-to-layout-owner'

export const RENDERER_LAYOUT_OWNER_BUNDLE = {
  showStartupLayoutFrames,
  showServerLayoutFrames,
  framesDrawWorkspace,
  serverTabIdOf,
  useLayoutOwnerPaneTree,
  followSleepingRecordsInLayoutOwner,
  forgetWindowLayoutCopies,
  settleWindowLayoutCopies,
  withMainOwnedView,
  patchWithMainOwnedView,
  entriesWithMainOwnedView,
  sendLayoutApply: sendLayoutApplyImpl,
  sendToServerMain: sendToServerMainImpl,
  recordLayoutApply: recordLayoutApplyImpl,
  dropTabThroughLayoutOwner: dropTabThroughLayoutOwnerImpl,
  setGroupRatioThroughLayoutOwner: setGroupRatioThroughLayoutOwnerImpl,
  sendEmptyGroupClosed,
  sendEmptyGroupCreated,
  addMountedPanes,
  addParkedPanes,
  mainListsWorkspaceTerminals,
  changedWindowWorkspaceViews,
  commitWindowViewReport,
  openAgentSessionTabThroughLayoutOwner,
  frameDrawnServerOfSimulatorTab,
  noteSimulatorTabCreatedHere,
  openingSimulatorTabId,
  openSimulatorTabThroughLayoutOwner,
  sendBrowserLayoutCommand,
  closeBrowserTabThroughLayoutOwner,
  withDrawnBrowserPages,
  openBrowserTabThroughLayoutOwner,
  renameEditorFilesThroughLayoutOwner,
  closeDroppedEditorFileTabsThroughLayoutOwner,
  closeFileTabsThroughLayoutOwner,
  openEditorTabThroughLayoutOwner,
  sendReusedEditorTabToLayoutOwner,
  reparentRestoredEditorThroughLayoutOwner,
  closeContentTabThroughLayoutOwner,
  sendTabOrderToLayoutOwner,
  recordChatPaneInLayoutOwner,
  recordTerminalTabCloseThroughLayoutOwner,
  recordPaneSleepThroughLayoutOwner,
  recordPaneWakeThroughLayoutOwner,
  buildSplitTerminalTabCreateCommand,
  createInitialTerminalThroughLayoutOwner,
  createSplitTerminalTabInLayoutOwner,
  recordCreatedTerminalTabInLayoutOwner,
  terminalCreationFields,
  terminalTabCreateCommand,
  withMainTerminalFacts,
  sendRenamableTabChangeToLayoutOwner,
  sendTabChangeToLayoutOwner,
  routeTerminalTabChangesThroughLayoutOwner
} as const

export type RendererLayoutOwnerBundle = typeof RENDERER_LAYOUT_OWNER_BUNDLE
