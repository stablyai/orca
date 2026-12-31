// The agents shared with a server's own Orca account (`orca serve` and orcad), kept as on a desktop.
// No window asks for an Accept here, so a server only takes up what its account accepted elsewhere.
import { getActiveOrcaProfileAccount } from '../../orca-profiles/cloud-auth/active-team-capabilities'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { SwitchedSharedBotHosts } from './switched-shared-bot-hosts'
import { createSharedBotHosts, followSharedBotHosts } from './shared-bot-hosts-install'

export type ServerSharedBotHosts = {
  hosts: SwitchedSharedBotHosts
  /** Follows the account's shares, once the runtime has its connector and `before` settled. */
  start: (runtime: OrcaRuntimeService, isFenced: () => boolean, before?: Promise<unknown>) => void
}

/** Keeps the shares from now, before the runtime exists: mail waits for them to load. */
export function keepServerSharedBotHosts(
  userDataPath: string,
  store: Pick<RuntimeStore, 'getBots'>,
  retireEnded?: () => Promise<void>
): ServerSharedBotHosts {
  let runtime: OrcaRuntimeService | null = null
  const cloud = () => runtime?.parts.bots.getConnectorCloud() ?? null
  // Current before the connector runs too, and never null only for being fenced to quit.
  const account = () => (cloud()?.isSigningOut() ? null : getActiveOrcaProfileAccount())
  const hosts = createSharedBotHosts({
    userDataPath,
    cloud,
    account,
    onlyAccount: true,
    ownAgents: () => ({
      bots: store.getBots?.() ?? [],
      hostKey: runtime?.parts.host.botShareDevices?.getE2EEPublicKey() ?? null
    }),
    publish: () => {},
    retireEnded
  })
  return {
    hosts,
    start: (running, isFenced, before) => {
      runtime = running
      // Already unreadable, the keys of an account left while no server ran go too.
      const left = hosts.leaveOtherAccounts(account())
      followSharedBotHosts(hosts, {
        cloud,
        isFenced,
        onOwnKeyReady: (listener) => running.parts.bots.onBotShareHostKeyReady(listener),
        before: () => Promise.all([before, left])
      })
      cloud()?.onAccountSwitched(() => {
        if (!isFenced()) {
          void hosts.leaveOtherAccounts(null).then(() => hosts.refresh())
        }
      })
    }
  }
}
