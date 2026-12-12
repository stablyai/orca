import {
  CLAUDE_LAUNCH_ACCOUNT_PIN_ENV,
  CODEX_LAUNCH_ACCOUNT_PIN_ENV
} from '../../../../shared/agent-accounts/launch-account-pin'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { WorkerAccountAgent } from '../../../../shared/orchestration/worker-accounts/worker-account-grant'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { OrchestrationError } from '../orchestration-error'

/** The launch env that runs one worker on a saved account of this host, leaving its selection alone. */
export async function localWorkerAccountPinEnv(
  agent: WorkerAccountAgent,
  accountId: string,
  settings: Partial<Pick<GlobalSettings, 'codexManagedAccounts'>> | undefined
): Promise<Record<string, string>> {
  if (agent === 'claude') {
    const router = getClaudeProfileRouter()
    if (!router?.savedAccount(accountId)) {
      throw refusal(`No saved Claude account ${accountId} on this computer.`)
    }
    // A legacy account still signed in only through System default runs from that folder.
    const home = router.coveredBySystemDefault(accountId)
      ? router.systemDefaultHome()
      : await router.prepareAccount(accountId)
    return { [CLAUDE_LAUNCH_ACCOUNT_PIN_ENV]: home }
  }
  const account = settings?.codexManagedAccounts?.find((saved) => saved.id === accountId)
  // Each host account refreshes in its own home, so a pinned launch races no other account.
  if (!account || account.managedHomeRuntime === 'wsl') {
    throw refusal(`No saved Codex account ${accountId} on this computer.`)
  }
  return { [CODEX_LAUNCH_ACCOUNT_PIN_ENV]: account.managedHomePath }
}

function refusal(message: string): OrchestrationError {
  return new OrchestrationError('invalid_argument', `${message} No effects were applied.`, {
    effectsApplied: false
  })
}
