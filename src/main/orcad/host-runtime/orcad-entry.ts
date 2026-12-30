import process from 'node:process'
import { startBackendCore } from '../../backend/core-runtime'
import { seedClaudePinnedPtyRegistry } from '../../claude-accounts/claude-pty-account-registries-startup'
import { resolveUserDataPath } from './orcad-app-paths'
import { prepareOrcadCliLauncher } from '../serve-startup/orcad-cli-launcher'
import { startOrcadChildProcessHelper } from './orcad-child-process-helper'
import { installOrcadHostAdapters, runOrcadQuitHandlers } from './orcad-host-adapters'
import { prepareOrcadSecretStoreAndMigrate } from '../credentials/orcad-secret-store-startup'
import type { OrcadHandle, OrcadOptions } from '../serve-startup/orcad-start-contract'
import { stampRuntimeSourceEnv } from '../../../shared/remote-runtime/host-catalog/runtime-source-env'
import { ORCA_SERVE_SUPERVISED_ENV } from '../../../shared/remote-runtime/serve-supervisor/serve-supervised-terminal-durability'
import { trackManagedProviderRelayOwnership } from '../../provider-relay/provider-relay-ownership'

/** Resolve after transport readiness publishes the desktop-compatible serve payload. */
export async function startOrcad(options: OrcadOptions = {}): Promise<OrcadHandle> {
  installOrcadHostAdapters()
  trackManagedProviderRelayOwnership()
  // Worker-row writers read the boot id synchronously; prime it before any worker starts.
  void import('../../system/system-boot').then(({ readSystemBootId }) => readSystemBootId())
  // Inherited terminal identity must not fence orcad’s CLI children to the launching desktop.
  stampRuntimeSourceEnv(process.env, null)
  const userDataPath = resolveUserDataPath()
  // Override inherited data roots so CLI-shared Codex homes resolve on this host.
  process.env.ORCA_USER_DATA_PATH = userDataPath
  startOrcadChildProcessHelper()
  await seedClaudePinnedPtyRegistry(userDataPath)
  return startBackendCore({
    userDataPath,
    supervised: process.env[ORCA_SERVE_SUPERVISED_ENV] === '1',
    startedByOrcaServe: process.env[ORCA_SERVE_SUPERVISED_ENV] !== undefined,
    options,
    prepareCliLauncher: prepareOrcadCliLauncher,
    prepareSecrets: prepareOrcadSecretStoreAndMigrate,
    runQuitHandlers: runOrcadQuitHandlers
  })
}
