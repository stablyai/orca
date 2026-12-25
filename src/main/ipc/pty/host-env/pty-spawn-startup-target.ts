import type { LocalWindowsTerminalRuntimeOptions } from '../../../../shared/shell/launch/local-windows-terminal-runtime'
import type { StartupCwdFallback } from '../../../../shared/shell/launch/startup-cwd-fallback'
import type { CodexAccountSelectionTarget } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import type { ClaudeAccountSelectionTarget } from '../../../claude-accounts/selection/runtime-selection'

export type PtySpawnStartupTarget = {
  cwd: string | undefined
  /** Already proven to exist by the WSL probe. */
  prevalidatedCwd?: string
  startupCwdFallback?: StartupCwdFallback
  correctStartupCwd?: string
  /** The cwd before any fallback; a reattach keeps it as the saved start folder. */
  requestedCwd: string | undefined
  terminalRuntimeOptions: LocalWindowsTerminalRuntimeOptions
  expectedWslDistro: string | null
  codexSelectionTarget: CodexAccountSelectionTarget
  /** WSL whenever the session runs there, even with a POSIX cwd and a Windows shell. */
  claudeSelectionTarget: ClaudeAccountSelectionTarget
  /** Resolved once for local Windows Git Bash spawns so later spawn steps reuse it. */
  gitBashAvailable?: boolean
  /** Set when this hold read the running list: the provider hold reuses that read, not another spawn's. */
  wslHoldReadAnchor?: number
}
