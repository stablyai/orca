import type { RuntimeAccountServices } from './runtime-account-controller'

/** CODEX_HOME of the selected host Orca account that launches here use; null when none. */
export function hostCodexLaunchHome(services: RuntimeAccountServices | null): string | null {
  return services?.codexAccounts.runtimeHomeService.getSelectedHostAccountCodexHomePath() ?? null
}
