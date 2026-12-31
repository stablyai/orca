import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import type { PairedHostNotice } from './account-switch-toasts'
import type { AgentHeldForUnsentTextEvent } from '#shared/agent-accounts/usage-limited-switch'

/** Says that a terminal, this window's or a paired host's, stayed on its account. */
export function announceHeldTerminal(
  held: AgentHeldForUnsentTextEvent,
  from?: PairedHostNotice
): void {
  void loadChunkWithRetry(() => import('./account-switch-toasts'), {
    reloadKey: 'account-switch-toasts'
  })
    .then((toasts) => toasts.announceAgentHeldForUnsentText(held, from))
    .catch((error: unknown) => console.error('Failed to announce a held restart:', error))
}
