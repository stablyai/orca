import type { TerminalExitCause } from '../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import type { PtySpawnOptions } from '../pty/provider-contract'

export type LocalPtyProviderOptions = {
  assertSpawnAccess?: (
    id: string,
    spawn: PtySpawnOptions,
    env: Record<string, string>,
    cwd: string,
    wsl: boolean,
    shellPath: string
  ) => Promise<void>
  /** Agent command selects overlay directories; disk-presence fallback can shadow another agent. */
  buildSpawnEnv?: (
    id: string,
    baseEnv: Record<string, string>,
    ctx?: {
      explicitEnv?: PtySpawnOptions['env']
      command?: string
      launchAgent?: PtySpawnOptions['launchAgent']
      codexHomePathOverride?: PtySpawnOptions['codexHomePathOverride']
      antigravityAccountPrepared?: boolean
      cwd?: string
      shellPath?: string
      isWsl?: boolean
      wslDistro?: string | null
      /** A restore no user act asked for (#35813): its prep must not start a stopped distro. */
      wslPassiveRestore?: boolean
    }
    // Async Codex hook/trust preparation must keep Electron main responsive (#16441).
  ) => Record<string, string> | Promise<Record<string, string>>
  /** Defaults to history isolation when a workspace id is present. */
  isHistoryEnabled?: () => boolean
  /** Persisted preference; COMSPEC identifies cmd.exe regardless of the chosen shell. */
  getWindowsShell?: () => string | undefined
  getDefaultShell?: () => string | undefined
  getWindowsPowerShellImplementation?: () => 'auto' | 'powershell.exe' | 'pwsh.exe' | undefined
  /** Absolute pwsh.exe for Auto, or null when none is installed. */
  findPwsh?: () => Promise<string | null>
  onSpawned?: (id: string, incarnationId: string) => void
  onExit?: (id: string, code: number, incarnationId: string, cause?: TerminalExitCause) => void
  onData?: (
    id: string,
    data: string,
    timestamp: number,
    sequenceChars?: number,
    transformed?: boolean
  ) => void
}
