import type { TerminalColdActivationController } from '../workspace-mounting/terminal-cold-activation'

export type TerminalWatcherInputSnapshot = Pick<
  TerminalColdActivationController,
  | 'activeTabId'
  | 'activeView'
  | 'activityTerminalPortals'
  | 'anyMountedWorktreeHasLayout'
  | 'backgroundMountRevision'
  | 'effectiveParkedTerminalWorktreeIds'
  | 'evictionExemptTerminalTabIds'
  | 'renderedActiveWorktreeId'
  | 'shownWorktreeIds'
  | 'startupTerminalTabHold'
  | 'workspaceSurfaceIds'
>
