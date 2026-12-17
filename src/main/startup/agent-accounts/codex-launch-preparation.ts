import { createCodexRuntimeHomeLaunchPreparation } from '../../codex/configuration/homes/codex-runtime-home-launch-preparation'
import { mainProcessState as state } from '../main-process-state'

const prepare = createCodexRuntimeHomeLaunchPreparation({
  getRuntimeHome: () => state.core.providerAccounts?.current?.codexRuntimeHome ?? null,
  getSettings: () => state.store?.getSettings()
})

export const prepareCodexRuntimeHomeForLaunch: typeof prepare = async (...args) => {
  await state.core.providerAccounts!.load()
  return prepare(...args)
}

/** Launch preparation and side-effect-free catalog reads must resolve one account-home key. */
export const codexStructuredLaunchHomeResolvers = {
  prepareCodexStructuredLaunch: ({
    launchEnv,
    pollWindowsSandboxMarker
  }: {
    launchEnv: NodeJS.ProcessEnv
    pollWindowsSandboxMarker?: boolean
  }) =>
    prepareCodexRuntimeHomeForLaunch(
      undefined,
      launchEnv,
      pollWindowsSandboxMarker === undefined ? undefined : { pollWindowsSandboxMarker }
    ),
  // Throw like preparation: null would silently key the catalog to the system home instead of the account.
  resolveCodexStructuredLaunchHome: ({ launchEnv }: { launchEnv: NodeJS.ProcessEnv }) => {
    return state.core.providerAccounts!.launchHome(launchEnv)
  }
}
