import { RuntimeClientError } from '../runtime/connection/types'
import { relayedWslRouteFor } from '../runtime/connection/relayed-wsl-route-id'

/** A relayed WSL host keeps its own id, so only the computer it runs on must be paired here. False
 *  for every other selector; throws for a relayed one whose computer is no longer paired. */
export function isPairedRelayedWslSelector(
  selector: string,
  environments: readonly { id: string; name: string }[]
): boolean {
  const route = relayedWslRouteFor(selector)
  if (!route) {
    return false
  }
  if (environments.some((environment) => environment.id === route.pairedEnvironmentId)) {
    return true
  }
  throw new RuntimeClientError(
    'invalid_argument',
    `Unknown Quibo server in --environment ${selector}: the computer this WSL host runs on is no longer paired here.`,
    {
      knownEnvironments: environments,
      nextSteps: [
        'Run `orca host list --include-wsl` to see every WSL host you can target and its flag.'
      ]
    }
  )
}

/** A command that acts on a desktop window refuses a relayed WSL host: it has no window of its
 *  own, and the window it shows in is on the computer it runs on, not the one this command reached. */
export function refuseRelayedWslWindowCommand(
  client: { environmentSelector: string | null },
  command: string
): void {
  if (!relayedWslRouteFor(client.environmentSelector)) {
    return
  }
  throw new RuntimeClientError(
    'invalid_argument',
    `${command} can’t target a WSL host relayed by another computer: it opens a desktop window, and that host has none. Nothing was sent.`,
    {
      nextSteps: [
        'Open the workspace in the Quibo app on this machine, or run the command on the computer the WSL host runs on.'
      ]
    }
  )
}
