import { createCodexRuntimeHomeLaunchPreparation } from '../../codex/configuration/homes/codex-runtime-home-launch-preparation'
import { mainProcessState as state } from '../main-process-state'

export const prepareCodexRuntimeHomeForLaunch = createCodexRuntimeHomeLaunchPreparation({
  getRuntimeHome: () => state.core.codexRuntimeHome,
  getSettings: () => state.store?.getSettings()
})

/** `accountId` is the chat's own saved account (its bot's); absent follows the selection. */
type StructuredLaunchInput = { launchEnv: NodeJS.ProcessEnv; accountId?: string }

/** Launch preparation and side-effect-free catalog reads must resolve one account-home key. */
export const codexStructuredLaunchHomeResolvers = {
  prepareCodexStructuredLaunch: ({
    launchEnv,
    pollWindowsSandboxMarker,
    accountId
  }: StructuredLaunchInput & { pollWindowsSandboxMarker?: boolean }) =>
    prepareCodexRuntimeHomeForLaunch(
      undefined,
      launchEnv,
      pollWindowsSandboxMarker === undefined ? undefined : { pollWindowsSandboxMarker },
      accountId
    ),
  // Throw like preparation: null would silently key the catalog to the system home instead of the account.
  resolveCodexStructuredLaunchHome: ({ launchEnv, accountId }: StructuredLaunchInput) => {
    const runtimeHome = state.core.codexRuntimeHome
    if (!runtimeHome) {
      throw new Error('Codex runtime home service is not initialized')
    }
    return runtimeHome.resolveHostCodexHomePathForLaunchReadOnly(launchEnv, accountId)
  }
}
