import type { LayoutApplyReply } from '#shared/workspace-layout/workspace-layout-command-types'
import type { TerminalGrid } from '#shared/workspace-layout/terminal-tab-types'
import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { WindowLayoutCommand } from './runtime-layout-apply'

/** What sizing a terminal needs of the runtime that runs it. */
export type TerminalSizeHost = {
  getStore(): RuntimeStore | null
  getTerminalSize(ptyId: string): { cols: number; rows: number } | null
  /** False when the resize failed; undefined when no controller can say. */
  resizePty(ptyId: string, cols: number, rows: number): boolean | undefined
  resizeHeadlessTerminal(ptyId: string, cols: number, rows: number): void
  /** The grid saved for the pane showing the terminal. */
  savedPaneGrid(ptyId: string): TerminalGrid | undefined
  applyLayoutCommand(command: WindowLayoutCommand): Promise<LayoutApplyReply>
  /** Whether the host's own window shows the terminal; only then does it hear of its fits. */
  windowShows(ptyId: string): boolean
  getNotifier(): Pick<RuntimeNotifier, 'terminalFitOverrideChanged'> | null
  phonesChanged(ptyId: string): void
}
