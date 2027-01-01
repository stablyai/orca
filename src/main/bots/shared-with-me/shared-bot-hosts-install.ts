// What keeps the agents shared with this host's Orca account, with or without a window: the desktop's
// handlers (ipc/shared-bot-hosts.ts) and a server (server-shared-bot-hosts.ts) both start it from here.
import type { SharedBotHostsState } from '#shared/bots/shared-with-me/shared-bot-hosts'
import { setSharedHosts } from '#shared/remote-runtime/pairing/shared-host-keys'
import type { ConnectorCloud } from '../../connector-cloud/connector-cloud'
import type { InviteWake, InviteWakeEvent } from '../../connector-cloud/connector-invite-wake'
import { onTeamCapabilitiesInvalidated } from '../../orca-profiles/cloud-auth/active-team-capabilities'
import { teamSharingOn } from '../team-share/team-sharing-switch'
import { reportingSharedBotsCloud, SharedBotHostFailures } from './shared-bot-host-failures'
import { keptSharedHostRegistry } from './shared-bot-host-key'
import { sharedBotsCloud } from './shared-bots-cloud'
import { SwitchedSharedBotHosts, type OwnAgents } from './switched-shared-bot-hosts'

/** The running connector's invite wake; one installed after these handlers is taken up on next use. */
function runningConnectorInvites(
  cloud: () => ConnectorCloud | null
): Pick<InviteWake, 'up' | 'listen'> {
  const listeners = new Set<(event: InviteWakeEvent) => void>()
  let heard: InviteWake | null = null
  const current = (): InviteWake | null => {
    const invites = cloud()?.invites ?? null
    if (invites && invites !== heard) {
      heard = invites
      invites.listen((event) => listeners.forEach((listener) => listener(event)))
    }
    return invites
  }
  return {
    get up() {
      return current()?.up ?? false
    },
    listen: (listener) => {
      listeners.add(listener)
      current()
      return () => listeners.delete(listener)
    }
  }
}

/** The one owner of this process's shared agents, set as the hosts its paired path reaches. */
export function createSharedBotHosts(args: {
  userDataPath: string
  cloud: () => ConnectorCloud | null
  account: () => string | null
  onlyAccount?: boolean
  ownAgents: () => OwnAgents
  publish: (state: SharedBotHostsState) => void
  /** Drops the saved sessions of shares that ended; orcad saves none, so it passes nothing. */
  retireEnded?: () => Promise<void>
}): SwitchedSharedBotHosts {
  const failures = new SharedBotHostFailures()
  const hosts = new SwitchedSharedBotHosts(
    {
      userDataPath: args.userDataPath,
      cloud: () => {
        const cloud = args.cloud()
        return cloud ? reportingSharedBotsCloud(sharedBotsCloud(cloud), failures) : null
      },
      failures,
      invites: runningConnectorInvites(args.cloud),
      account: args.account,
      onlyAccount: args.onlyAccount ?? true,
      connectorOrigin: () => args.cloud()?.origin() ?? null,
      publish: args.publish
    },
    teamSharingOn,
    args.ownAgents
  )
  setSharedHosts(
    keptSharedHostRegistry(
      hosts.store,
      (among) => hosts.listed(among),
      () => hosts.ready(),
      teamSharingOn
    )
  )
  // A share that ended takes its host's saved session with it now, not at a later restart.
  hosts.store.onRemoved(() => {
    void args
      .retireEnded?.()
      .catch((error: unknown) => console.warn('[shared-agents] ended share cleanup failed', error))
  })
  return hosts
}

/** Follows the cloud's list while sharing is on. Turning it on or off applies live, the kept shares
 *  untouched either way. */
export function followSharedBotHosts(
  hosts: SwitchedSharedBotHosts,
  args: {
    cloud: () => ConnectorCloud | null
    isFenced: () => boolean
    onOwnKeyReady: (listener: () => void) => () => void
    /** Work on the kept shares that each start waits for. */
    before: () => Promise<unknown>
    changed?: () => void
    /** Null while the saved sign-in can't be read; unset, sharing is on or off. */
    sharing?: () => boolean | null
  }
): () => void {
  const sharing = args.sharing ?? teamSharingOn
  const stopKey = args.onOwnKeyReady(() => {
    hosts.endHiddenConnections()
    args.changed?.()
  })
  const start = () => hosts.start(args.before())
  let on = sharing()
  if (!args.isFenced() && on) {
    start()
  }
  const stopSwitch = onTeamCapabilitiesInvalidated(() => {
    const next = sharing()
    if (args.isFenced() || next === on) {
      return
    }
    on = next
    if (on) {
      start()
    } else {
      hosts.stop()
      args.cloud()?.invites.releaseShares()
    }
    args.changed?.()
  })
  return () => {
    stopKey()
    stopSwitch()
  }
}
