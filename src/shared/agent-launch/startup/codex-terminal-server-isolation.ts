import type { GlobalSettings } from '../../settings/global-settings-types'
import { DISPATCH_CAPABILITY_ENV } from '../../orchestration/dispatch-capability'

type CodexTerminalServerIsolationSettings =
  | Partial<Pick<GlobalSettings, 'codexTerminalServerIsolation' | 'codexSharedServerWarning'>>
  | null
  | undefined

// Why this name: the codex shell wrapper (codex-shell-launch-preflight.ts) reads it to skip --no-daemon.
const CODEX_ISOLATE_ENV = 'ORCA_CODEX_ISOLATE'

export function isCodexTerminalServerIsolationEnabled(
  settings: CodexTerminalServerIsolationSettings
): boolean {
  return settings?.codexTerminalServerIsolation !== false
}

/** The warning belongs to isolation: with it off, sharing the server is what the user chose. */
export function isCodexSharedServerWarningEnabled(
  settings: CodexTerminalServerIsolationSettings
): boolean {
  return (
    isCodexTerminalServerIsolationEnabled(settings) && settings?.codexSharedServerWarning !== false
  )
}

/** Opt-out only: with isolation on nothing is injected, so behaviour matches the pre-setting default. */
export function withCodexTerminalServerIsolationEnv(
  env: Record<string, string> | undefined,
  settings: CodexTerminalServerIsolationSettings
): Record<string, string> | undefined {
  if (isCodexTerminalServerIsolationEnabled(settings)) {
    return env
  }
  // Why omit: every tab that shares the Codex server started here could then report as this worker.
  const { [DISPATCH_CAPABILITY_ENV]: _omitted, ...shared } = env ?? {}
  return { ...shared, [CODEX_ISOLATE_ENV]: '0' }
}
