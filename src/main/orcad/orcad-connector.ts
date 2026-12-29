import { ConnectorTurnEvents } from '../connector-cloud/connector-turn-events'
import { onSystemResume } from '../power/system-power-lifecycle'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { requireLoadedBotSubsystems } from '../runtime/construction/bot-subsystems-slot'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { BackendServiceCleanup } from '../backend/service-composition'

/** orcad's connector, as its own Orca account and install id; installed before RPC admits a sign-in. */
export function installOrcadConnector(
  runtime: OrcaRuntimeService,
  store: Store,
  registerCleanup: (cleanup: BackendServiceCleanup) => void,
  kind: 'desktop' | 'serve'
): { connect: () => void; fence: () => void; lifetime: AbortSignal } {
  const lifetime = new AbortController()
  // orcad loads the bot subsystems before it builds its runtime.
  const host = requireLoadedBotSubsystems().installConnectorHost({
    runtime,
    store,
    userDataPath: getAppEnvironment().getPath('userData'),
    kind,
    isFenced: () => lifetime.signal.aborted
  })
  const fence = (): void => {
    lifetime.abort()
    runtime.getConnectorCloud()?.fence()
  }
  return {
    fence,
    lifetime: lifetime.signal,
    // orcad applies no persisted proxy, so it connects once its RPC is up. Call it after RPC and
    // automations register their cleanups: cleanups run newest first, so the fence comes before both.
    connect: () => {
      registerCleanup(async () => {
        fence()
        host.stop()
        // Records of which Slack drawing each bot shows get one bounded last try before exit.
        await runtime.bots.slackIcons.shownRecords.finalSave()
      })
      if (kind === 'desktop') {
        registerCleanup(onSystemResume(host.refreshLinearLogins))
        host.startPhoneAccess()
      }
      runtime.getConnectorCloud()?.connect()
    }
  }
}

/** Join after both host.stop() and chat teardown, while the profile is still writable. */
export function settleOrcadConnectorTurns(): Promise<void> {
  return ConnectorTurnEvents.settled()
}
