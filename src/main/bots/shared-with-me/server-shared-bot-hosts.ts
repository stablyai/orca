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
  const cloud = () => runtime?.getConnectorCloud() ?? null
  const account = () => {
    const connector = cloud()
    return connector ? connector.signedInAccount() : getActiveOrcaProfileAccount()
  }
  // A sign-out or switch made while no server ran is taken up before anyone reads the shares.
  let left: Promise<void> | null = null
  const ready = () => (left ??= hosts.leaveOtherAccounts(account()))
  const hosts: SwitchedSharedBotHosts = createSharedBotHosts({
    userDataPath,
    cloud,
    account,
    ownAgents: () => ({
      bots: store.getBots?.() ?? [],
      hostKey: runtime?.parts.host.botShareDevices?.getE2EEPublicKey() ?? null
    }),
    publish: () => {},
    retireEnded,
    ready
  })
  void ready()
  return {
    hosts,
    start: (running, isFenced, before) => {
      runtime = running
      followSharedBotHosts(hosts, {
        cloud,
        isFenced,
        onOwnKeyReady: (listener) => running.onBotShareHostKeyReady(listener),
        before: async () => {
          await before
          // Again: a sign-in may have landed since. A fenced connector would read as signed out.
          if (!isFenced()) {
            await hosts.leaveOtherAccounts(account())
          }
        }
      })
      cloud()?.onAccountSwitched((next) => {
        if (!isFenced()) {
          void hosts.leaveOtherAccounts(next).then(() => hosts.refresh())
        }
      })
    }
  }
}
