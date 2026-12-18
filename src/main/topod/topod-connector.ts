import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { requireLoadedBotSubsystems } from '../runtime/construction/bot-subsystems-slot'
import type { Store } from '../persistence/loading-store/store'
import type { TopoRuntimeService } from '../runtime/topo-runtime'
import type { BackendServiceCleanup } from '../backend/service-composition'

/** topod's connector, as its own Topo account and install id; installed before RPC admits a sign-in. */
export function installTopodConnector(
  runtime: TopoRuntimeService,
  store: Store,
  registerCleanup: (cleanup: BackendServiceCleanup) => void
): { connect: () => void } {
  let stopping = false
  // topod loads the bot subsystems before it builds its runtime.
  const host = requireLoadedBotSubsystems().installConnectorHost({
    runtime,
    store,
    userDataPath: getAppEnvironment().getPath('userData'),
    kind: 'serve',
    isFenced: () => stopping
  })
  return {
    // topod applies no persisted proxy, so it connects once its RPC is up. Call it after RPC and
    // automations register their cleanups: cleanups run newest first, so the fence comes before both.
    connect: () => {
      registerCleanup(async () => {
        stopping = true
        runtime.getConnectorCloud()?.fence()
        host.stop()
        // Records of which Slack drawing each bot shows get one bounded last try before exit.
        await runtime.bots.slackIcons.shownRecords.finalSave()
      })
      runtime.getConnectorCloud()?.connect()
    }
  }
}
