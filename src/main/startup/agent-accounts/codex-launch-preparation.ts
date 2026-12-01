import { createCodexRuntimeHomeLaunchPreparation } from '../../codex/configuration/homes/codex-runtime-home-launch-preparation'
import { readCodexHomeFactsInWorker } from '../../codex-accounts/managed-homes/codex-home-read-worker'
import { mainProcessState as state } from '../main-process-state'

export const prepareCodexRuntimeHomeForLaunch = createCodexRuntimeHomeLaunchPreparation({
  getRuntimeHome: () => state.core.codexRuntimeHome,
  getSettings: () => state.store?.getSettings()
})

/** Launch preparation and side-effect-free catalog reads must resolve one account-home key. */
export const codexStructuredLaunchHomeResolvers = {
  prepareCodexStructuredLaunch: ({ launchEnv }: { launchEnv: NodeJS.ProcessEnv }) =>
    prepareCodexRuntimeHomeForLaunch(undefined, launchEnv),
  // Throw like preparation: null would silently key the catalog to the system home instead of the account.
  resolveCodexStructuredLaunchHome: ({ launchEnv }: { launchEnv: NodeJS.ProcessEnv }) => {
    const runtimeHome = state.core.codexRuntimeHome
    if (!runtimeHome) {
      throw new Error('Codex runtime home service is not initialized')
    }
    return runtimeHome.resolveHostCodexHomePathForLaunchReadOnly(launchEnv)
  }
}

/** Read-only host Codex launch-home resolution with its disk checks off the main thread. */
export async function readCodexStructuredLaunchHomeAsync({
  launchEnv,
  signal
}: {
  launchEnv: Record<string, string>
  signal?: AbortSignal
}): Promise<string | null> {
  const runtimeHome = state.core.codexRuntimeHome
  if (!runtimeHome) {
    throw new Error('Codex runtime home service is not initialized')
  }
  return runtimeHome.resolveHostCodexHomePathForLaunchReadOnlyAsync(
    launchEnv,
    (job, readSignal) => readCodexHomeFactsInWorker(job, { signal: readSignal }),
    { signal }
  )
}
