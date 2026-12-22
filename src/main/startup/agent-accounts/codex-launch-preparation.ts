import { createCodexRuntimeHomeLaunchPreparation } from '../../codex/configuration/homes/codex-runtime-home-launch-preparation'
import { mainProcessState as state } from '../main-process-state'

export const prepareCodexRuntimeHomeForLaunch = createCodexRuntimeHomeLaunchPreparation({
  getRuntimeHome: () => state.core.codexRuntimeHome,
  getSettings: () => state.store?.getSettings()
})

/** Launch preparation and side-effect-free catalog reads must resolve one account-home key. */
export const codexStructuredLaunchHomeResolvers = {
  prepareCodexStructuredLaunch: ({
    launchEnv,
    pollWindowsSandboxMarker,
    assertHome,
    reusePreparedLaunch
  }: {
    launchEnv: NodeJS.ProcessEnv
    assertHome?: (home: string | null) => void | Promise<void>
    reusePreparedLaunch?: boolean
    pollWindowsSandboxMarker?: boolean
  }) =>
    prepareCodexRuntimeHomeForLaunch(undefined, launchEnv, {
      pollWindowsSandboxMarker,
      assertHome,
      reusePreparedLaunch
    }),
  // Throw like preparation: null would silently key the catalog to the system home instead of the account.
  resolveCodexStructuredLaunchHome: ({ launchEnv }: { launchEnv: NodeJS.ProcessEnv }) => {
    const runtimeHome = state.core.codexRuntimeHome
    if (!runtimeHome) {
      throw new Error('Codex runtime home service is not initialized')
    }
    return runtimeHome.resolveHostCodexHomePathForLaunchReadOnlyNonBlocking(launchEnv)
  }
}
