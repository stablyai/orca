import type {
  JiraSetupDestination,
  JiraSetupOpen
} from '../../../../../src/shared/work-items/jira-mobile-setup'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { JiraSetupRoute, readJiraSetupInstallation } from './jira-setup-transport'

export type JiraSetupAttempt = {
  installationId: string
  destination: JiraSetupDestination
  outcome: 'unknown' | 'connected'
}

export type JiraSetupWork = {
  route: JiraSetupRoute
  busy: boolean
  handedOff: boolean
  destination?: JiraSetupOpen
}

export type JiraSetupStatusCheck =
  | 'idle'
  | 'checking'
  | 'present'
  | 'absent'
  | 'unreachable'
  | 'unreadable'
  | 'changed'

class DestinationChanged extends Error {}

/** A read-only look at what the attempt's installation holds now; it never settles the attempt. */
export async function checkJiraSetupStatus(
  client: RpcClient,
  selected: () => boolean,
  attempt: JiraSetupAttempt,
  work: { current: JiraSetupWork | null },
  setStatus: (status: JiraSetupStatusCheck) => void
): Promise<void> {
  let checking: JiraSetupWork | undefined
  // A different installation behind this route cannot answer for the attempt; reconnecting won't help.
  const failure = (): JiraSetupStatusCheck => {
    if (client.getState() !== 'connected') {
      return 'unreachable'
    }
    const installation = readJiraSetupInstallation(client)
    return installation && installation !== attempt.installationId ? 'changed' : 'unreachable'
  }
  setStatus('checking')
  try {
    checking = {
      route: new JiraSetupRoute(client, selected, () => {
        if (work.current === checking) {
          setStatus(failure())
        }
      }),
      busy: true,
      handedOff: false
    }
    work.current = checking
    if (checking.route.installationId !== attempt.installationId) {
      throw new DestinationChanged()
    }
    const destination = await checking.route.open()
    if (
      destination.executionHost !== attempt.destination.executionHost ||
      destination.source.sourceId !== attempt.destination.source.sourceId
    ) {
      throw new DestinationChanged()
    }
    const observed = await checking.route.status(destination)
    if (work.current === checking && checking.route.current()) {
      setStatus(observed.credentialError ? 'unreadable' : observed.connected ? 'present' : 'absent')
    }
  } catch (error) {
    if (!checking || work.current === checking) {
      setStatus(error instanceof DestinationChanged ? 'changed' : failure())
    }
  } finally {
    if (checking && work.current === checking) {
      checking.route.close()
      work.current = null
    }
  }
}
