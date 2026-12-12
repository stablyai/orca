import type { CodexManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import type { RuntimeAccountServices } from '../../runtime/agent-session/environment/runtime-account-services'
import { getSystemCodexHomePath } from '../../codex/configuration/homes/codex-home-paths'
import { runCodexHookPassOnTrustWorker } from '../../codex/trust/project-trust/codex-project-trust-worker-client'

export type CapacityCodexHomes = Pick<
  RuntimeAccountServices['codexAccounts']['runtimeHomeService'],
  'resolveCodexManagedAccountHomeForInactiveFetch' | 'prepareAccountHistory'
>

export async function prepareCapacityCodexHome(
  service: CapacityCodexHomes,
  account: CodexManagedAccount
): Promise<string> {
  const resolved = await service.resolveCodexManagedAccountHomeForInactiveFetch(account)
  if (resolved.kind !== 'ready') {
    throw new Error('The selected Codex capacity account is unavailable.')
  }
  const home = resolved.homePath
  const result = await runCodexHookPassOnTrustWorker({
    mode: 'mirror',
    runtimeHomePath: home,
    configMirror: { runtimeHomePath: home, systemHomePath: getSystemCodexHomePath() },
    observation: null,
    prepareResources: true
  })
  if (!result.config || 'error' in result.config || result.effectsError) {
    throw new Error('Could not prepare the selected Codex account configuration.')
  }
  await service.prepareAccountHistory(home, { forLaunch: true })
  return home
}
