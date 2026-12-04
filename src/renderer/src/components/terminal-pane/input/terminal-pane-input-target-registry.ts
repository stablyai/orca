import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import type { PtyTransport } from '../pty-transport/pty-transport-types'

export type TerminalPaneInputTarget = {
  tabId: string
  worktreeId: string
  cwd?: string
  activePaneIsChatLeaf: boolean
  managerRef: { current: PaneManager | null }
  paneTransportsRef: { current: Map<number, PtyTransport> }
}

const inputTargets = new Map<string, TerminalPaneInputTarget>()

export function registerTerminalPaneInputTarget(target: TerminalPaneInputTarget): () => void {
  inputTargets.set(target.tabId, target)
  return () => {
    if (inputTargets.get(target.tabId) === target) {
      inputTargets.delete(target.tabId)
    }
  }
}

export function terminalPaneInputTarget(tabId: string): TerminalPaneInputTarget | null {
  return inputTargets.get(tabId) ?? null
}
