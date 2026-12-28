// Window-only: this desktop's view of the agents shared with its Orca account. Their hosts are reached
// as paired servers through runtimeEnvironments (shared-host-keys.ts); this computer's own phones only
// ask for keys of their own (rpc/methods/bots/sharing/share-phone.ts).
import type { IpcHandleRegistrar } from './lazy-ipc-group'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { broadcastToAllWindows } from '../host/full-window-broadcast-port'
import {
  areActiveTeamCapabilitiesKnown,
  onTeamCapabilitiesInvalidated
} from '../orca-profiles/cloud-auth/active-team-capabilities'
import { z } from 'zod'
import { BotShareIdSchema } from '#shared/bots/sharing/bot-team-shares'
import type { SharedBotHostsState } from '#shared/bots/shared-with-me/shared-bot-hosts'
import type { ConnectorCloud } from '../connector-cloud/connector-cloud'
import type { InviteWake, InviteWakeEvent } from '../connector-cloud/connector-invite-wake'
import type { SharedBotHosts } from '../bots/shared-with-me/shared-bot-hosts'
import { setSharedBotHostSidebarOrder } from '../bots/shared-with-me/shared-bot-mine-apply'
import { SwitchedSharedBotHosts } from '../bots/shared-with-me/switched-shared-bot-hosts'
import { sharedBotsCloud } from '../bots/shared-with-me/shared-bots-cloud'
import {
  reportingSharedBotsCloud,
  SharedBotHostFailures
} from '../bots/shared-with-me/shared-bot-host-failures'
import { setSharedHostsOwner } from '../bots/shared-with-me/runtime-environment-shared-hosts'
import { retireStateOfEndedSharedHosts } from '../runtime/environments/saved-runtime-environments'
import { setSharedHosts } from '#shared/remote-runtime/pairing/shared-host-keys'
import { keptSharedHostRegistry } from '../bots/shared-with-me/shared-bot-host-key'
import { removeOldSharedBotHomes } from '../bots/shared-with-me/shared-bot-home-cleanup'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { onTeamSharingSwitched, teamSharingOn } from '../bots/team-share/team-sharing-switch'

const ShareArgs = lazyZodSchema(() => z.object({ shareId: BotShareIdSchema }))
const SendAgainArgs = lazyZodSchema(() =>
  z.object({
    environmentId: z.string().min(1),
    clientMessageId: z.string().min(1)
  })
)
const HostArgs = lazyZodSchema(() => z.object({ environmentId: z.string().min(1) }))
const SidebarOrderArgs = lazyZodSchema(() =>
  z.object({
    environmentId: z.string().min(1),
    sidebarOrder: z.number().int().nonnegative()
  })
)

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

export function registerSharedBotHostsHandlers(args: {
  userDataPath: string
  registrar: IpcHandleRegistrar & { removeHandler?(channel: string): void }
  runtime: OrcaRuntimeService
  store: Store
  onFocus: (listener: () => void) => void
  isFenced: () => boolean
  backendLifetime?: AbortSignal
}): SharedBotHosts {
  const { registrar, runtime, store, backendLifetime } = args
  const getCloud = () => runtime.getConnectorCloud()
  const canList = () =>
    !backendLifetime ||
    (!backendLifetime.aborted && (teamSharingOn() || areActiveTeamCapabilitiesKnown()))
  const failures = new SharedBotHostFailures()
  const send = (state: SharedBotHostsState): void => {
    if (!canList()) {
      return
    }
    hosts.phones.noteListed(() => runtime.notifySharedBotsChanged())
    broadcastToAllWindows('sharedBotHosts:changed', state)
  }
  const hosts = new SwitchedSharedBotHosts(
    {
      userDataPath: args.userDataPath,
      cloud: () => {
        const cloud = getCloud()
        return cloud ? reportingSharedBotsCloud(sharedBotsCloud(cloud), failures) : null
      },
      failures,
      invites: runningConnectorInvites(getCloud),
      account: () => getCloud()?.signedInAccount() ?? null,
      connectorOrigin: () => getCloud()?.origin() ?? null,
      publish: send
    },
    teamSharingOn,
    () => ({
      bots: store.getBots(),
      hostKey: runtime.botShareDevices?.getE2EEPublicKey() ?? null
    })
  )
  const offKey = runtime.onBotShareHostKeyReady(() => {
    hosts.endHiddenConnections()
    void hosts.ready().then(() => send(hosts.state()))
  })
  backendLifetime?.addEventListener('abort', offKey, { once: true })
  const channels = [
    'sharedBotHosts:list',
    'sharedBotHosts:sendAgain',
    'sharedBotHosts:accept',
    'sharedBotHosts:decline',
    'sharedBotHosts:dialHeldNow',
    'sharedBotHosts:setSidebarOrder'
  ]
  for (const channel of channels) {
    registrar.removeHandler?.(channel)
  }
  // Answered once the kept shares are loaded, so the window never reads an empty list as "none".
  registrar.handle('sharedBotHosts:list', async () => {
    await hosts.ready()
    if (!canList()) {
      throw new Error('Shared agents are unavailable until the account is known.')
    }
    return hosts.state()
  })
  // Off, the window's asks change nothing: false, as for a share that isn't offered now.
  registrar.handle('sharedBotHosts:sendAgain', (_event, raw: unknown) => {
    const { environmentId, clientMessageId } = SendAgainArgs.parse(raw)
    return teamSharingOn() && hosts.sendAgain(environmentId, clientMessageId)
  })
  registrar.handle(
    'sharedBotHosts:accept',
    (_event, raw: unknown) => teamSharingOn() && hosts.accept(ShareArgs.parse(raw).shareId)
  )
  registrar.handle(
    'sharedBotHosts:decline',
    (_event, raw: unknown) => teamSharingOn() && hosts.decline(ShareArgs.parse(raw).shareId)
  )
  registrar.handle('sharedBotHosts:dialHeldNow', (_event, raw: unknown) => {
    const { environmentId } = HostArgs.parse(raw)
    if (teamSharingOn()) {
      hosts.dialHeldNow(environmentId)
    }
  })
  registrar.handle('sharedBotHosts:setSidebarOrder', async (_event, raw: unknown) => {
    const { environmentId, sidebarOrder } = SidebarOrderArgs.parse(raw)
    if (!teamSharingOn()) {
      return false
    }
    await hosts.ready()
    const outcome = setSharedBotHostSidebarOrder(hosts.store, environmentId, sidebarOrder)
    if (outcome === 'changed') {
      send(hosts.state())
    }
    return outcome !== null
  })
  setSharedHosts(
    keptSharedHostRegistry(
      hosts.store,
      (among) => hosts.listed(among),
      () => hosts.ready(),
      teamSharingOn
    )
  )
  setSharedHostsOwner(hosts, backendLifetime)
  // A share that ended takes its host's saved session with it now, not at a later restart.
  hosts.store.onRemoved(() => {
    void retireStateOfEndedSharedHosts().catch((error: unknown) =>
      console.warn('[shared-agents] ended share cleanup failed', error)
    )
  })
  // Started after it, so no refresh rewrites a share while its old home is removed. Off, neither
  // runs; turning sharing on or off applies live, the kept shares untouched either way.
  const start = () =>
    hosts.start(
      hosts
        .ready()
        .then(() =>
          removeOldSharedBotHomes({
            folderWorkspaceIds: () => store.getFolderWorkspaces().map((home) => home.id),
            deleteFolderWorkspace: (id) =>
              runtime.deleteFolderWorkspace(id, { discardUnsavedDrafts: true }),
            userDataPath: args.userDataPath,
            store: hosts.store
          })
        )
        .catch((error: unknown) => console.warn('[shared-agents] old home cleanup failed', error))
    )
  if (!args.isFenced() && teamSharingOn()) {
    start()
  }
  const stopSwitch = onTeamSharingSwitched((on) => {
    if (args.isFenced()) {
      return
    }
    if (on) {
      start()
    } else {
      hosts.stop()
      getCloud()?.invites.releaseShares()
    }
    void hosts.ready().then(() => send(hosts.state()))
  })
  backendLifetime?.addEventListener('abort', stopSwitch, { once: true })
  if (!canList() && backendLifetime) {
    // A known disabled account must also replace the previous core's list.
    const off = onTeamCapabilitiesInvalidated(() => {
      if (canList()) {
        off()
        if (!teamSharingOn()) {
          void hosts.ready().then(() => send(hosts.state()))
        }
      }
    })
    backendLifetime.addEventListener('abort', off, { once: true })
  }
  // A share made while this window was in the background shows on return, not at the next idle read.
  let readOnFocusAt = 0
  args.onFocus(() => {
    // The invite wake already said whether anything changed.
    if (getCloud()?.invites.up) {
      return
    }
    if (Date.now() - readOnFocusAt >= SHARED_BOT_HOSTS_FOCUS_READ_GAP_MS) {
      readOnFocusAt = Date.now()
      void hosts.refresh()
    }
  })
  return hosts
}

const SHARED_BOT_HOSTS_FOCUS_READ_GAP_MS = 60_000
