import {
  getPRAutoRefreshCadence,
  type PRAutoRefreshCadence
} from '../../../../shared/source-control/hosted-review/review-refresh-policy'

let userAway = false
let machineHot = false
let remoteClients = 0

function eased(): boolean {
  // A connected phone or paired desktop shows this host's reads, so neither absence nor heat slows them.
  return remoteClients === 0 && (machineHot || userAway)
}

/** The cadence for timed reads of shown rows only: a chat waiting for CI keeps the user's own. */
export function timedPRRefreshCadence(): PRAutoRefreshCadence {
  const cadence = getPRAutoRefreshCadence()
  return cadence === 'default' && eased() ? 'reduced' : cadence
}

function change(apply: () => void): void {
  const before = eased()
  apply()
  if (eased() !== before) {
    void import('./pr-refresh-coordinator')
      .then(({ retimePRRefreshesForCadence }) => retimePRRefreshesForCadence())
      .catch(() => {})
  }
}

export function setPRRefreshDesktopState(state: { away: boolean; hot: boolean }): void {
  change(() => {
    userAway = state.away
    machineHot = state.hot
  })
}

/** Holds the user's own cadence while a client on another device is connected. */
export function holdPRRefreshForRemoteClient(): () => void {
  change(() => {
    remoteClients += 1
  })
  let held = true
  return () => {
    if (held) {
      held = false
      change(() => {
        remoteClients -= 1
      })
    }
  }
}
