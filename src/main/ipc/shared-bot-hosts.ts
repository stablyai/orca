// Window-only: this desktop's view of the agents shared with its Orca account. Their hosts are reached
// as paired servers through runtimeEnvironments (shared-host-keys.ts); this computer's own phones only
// ask for keys of their own (rpc/methods/bots/sharing/share-phone.ts).
import { BrowserWindow, ipcMain } from 'electron'
import { z } from 'zod'
import { BotShareIdSchema } from '../../shared/bots/sharing/bot-team-shares'
import type { SharedBotHostsState } from '../../shared/bots/shared-with-me/shared-bot-hosts'
import type { ConnectorCloud } from '../connector-cloud/connector-cloud'
import type { InviteWake, InviteWakeEvent } from '../connector-cloud/connector-invite-wake'
import type { SharedBotHosts } from '../bots/shared-with-me/shared-bot-hosts'
import { setSharedBotHostSidebarOrder } from '../bots/shared-with-me/shared-bot-mine-apply'
import {
  SwitchedSharedBotHosts,
  type OwnAgents
} from '../bots/shared-with-me/switched-shared-bot-hosts'
import { sharedBotsCloud } from '../bots/shared-with-me/shared-bots-cloud'
import {
  reportingSharedBotsCloud,
  SharedBotHostFailures
} from '../bots/shared-with-me/shared-bot-host-failures'
import { setSharedHostsOwner } from '../bots/shared-with-me/runtime-environment-shared-hosts'
import { retireStateOfEndedSharedHosts } from '../runtime/environments/saved-runtime-environments'
import { setSharedHosts } from '../../shared/remote-runtime/pairing/shared-host-keys'
import { keptSharedHostRegistry } from '../bots/shared-with-me/shared-bot-host-key'
import {
  removeOldSharedBotHomes,
  type SharedBotHomeCleanupDeps
} from '../bots/shared-with-me/shared-bot-home-cleanup'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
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
  cloud: () => ConnectorCloud | null
  isFenced: () => boolean
  homes: Pick<SharedBotHomeCleanupDeps, 'folderWorkspaceIds' | 'deleteFolderWorkspace'>
  /** The list this computer's phones read (sharedBots.phone.list) changed. */
  phoneSharesChanged: () => void
  ownAgents: () => OwnAgents
  onOwnKeyReady: (listener: () => void) => void
}): SharedBotHosts {
  const failures = new SharedBotHostFailures()
  const send = (state: SharedBotHostsState): void => {
    hosts.phones.noteListed(args.phoneSharesChanged)
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.webContents.isDestroyed()) {
        window.webContents.send('sharedBotHosts:changed', state)
      }
    }
  }
  const hosts = new SwitchedSharedBotHosts(
    {
      userDataPath: args.userDataPath,
      cloud: () => {
        const cloud = args.cloud()
        return cloud ? reportingSharedBotsCloud(sharedBotsCloud(cloud), failures) : null
      },
      failures,
      invites: runningConnectorInvites(args.cloud),
      account: () => args.cloud()?.signedInAccount() ?? null,
      connectorOrigin: () => args.cloud()?.origin() ?? null,
      publish: send
    },
    teamSharingOn,
    args.ownAgents
  )
  args.onOwnKeyReady(() => {
    hosts.endHiddenConnections()
    void hosts.ready().then(() => send(hosts.state()))
  })
  const channels = [
    'sharedBotHosts:list',
    'sharedBotHosts:sendAgain',
    'sharedBotHosts:accept',
    'sharedBotHosts:decline',
    'sharedBotHosts:dialHeldNow',
    'sharedBotHosts:setSidebarOrder'
  ]
  for (const channel of channels) {
    ipcMain.removeHandler(channel)
  }
  // Answered once the kept shares are loaded, so the window never reads an empty list as "none".
  ipcMain.handle('sharedBotHosts:list', async () => {
    await hosts.ready()
    return hosts.state()
  })
  // Off, the window's asks change nothing: false, as for a share that isn't offered now.
  ipcMain.handle('sharedBotHosts:sendAgain', (_event, raw: unknown) => {
    const { environmentId, clientMessageId } = SendAgainArgs.parse(raw)
    return teamSharingOn() && hosts.sendAgain(environmentId, clientMessageId)
  })
  ipcMain.handle(
    'sharedBotHosts:accept',
    (_event, raw: unknown) => teamSharingOn() && hosts.accept(ShareArgs.parse(raw).shareId)
  )
  ipcMain.handle(
    'sharedBotHosts:decline',
    (_event, raw: unknown) => teamSharingOn() && hosts.decline(ShareArgs.parse(raw).shareId)
  )
  ipcMain.handle('sharedBotHosts:dialHeldNow', (_event, raw: unknown) => {
    const { environmentId } = HostArgs.parse(raw)
    if (teamSharingOn()) {
      hosts.dialHeldNow(environmentId)
    }
  })
  ipcMain.handle('sharedBotHosts:setSidebarOrder', async (_event, raw: unknown) => {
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
  setSharedHostsOwner(hosts)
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
            ...args.homes,
            userDataPath: args.userDataPath,
            store: hosts.store
          })
        )
        .catch((error: unknown) => console.warn('[shared-agents] old home cleanup failed', error))
    )
  if (!args.isFenced() && teamSharingOn()) {
    start()
  }
  onTeamSharingSwitched((on) => {
    if (args.isFenced()) {
      return
    }
    if (on) {
      start()
    } else {
      hosts.stop()
      args.cloud()?.invites.releaseShares()
    }
    void hosts.ready().then(() => send(hosts.state()))
  })
  return hosts
}
