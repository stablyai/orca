// Window-only: this desktop's view of the agents shared with its Orca account. Their hosts are reached
// as paired servers through runtimeEnvironments (shared-host-keys.ts); this computer's own phones only
// ask for keys of their own (rpc/methods/bots/sharing/share-phone.ts).
import { BrowserWindow, ipcMain } from 'electron'
import { z } from 'zod'
import { BotShareIdSchema } from '#shared/bots/sharing/bot-team-shares'
import type { SharedBotHostsState } from '#shared/bots/shared-with-me/shared-bot-hosts'
import type { ConnectorCloud } from '../connector-cloud/connector-cloud'
import { retireStateOfEndedSharedHosts } from '../runtime/environments/saved-runtime-environments'
import { translateMain } from '../i18n/main-i18n'
import { setSharedBotAnswerTranslator } from '../bots/shared-with-me/shared-bot-host-answers'
import type { SharedBotHosts } from '../bots/shared-with-me/shared-bot-hosts'
import { setSharedBotHostSidebarOrder } from '../bots/shared-with-me/shared-bot-mine-apply'
import type { OwnAgents } from '../bots/shared-with-me/switched-shared-bot-hosts'
import {
  createSharedBotHosts,
  followSharedBotHosts
} from '../bots/shared-with-me/shared-bot-hosts-install'
import { setSharedHostsOwner } from '../bots/shared-with-me/runtime-environment-shared-hosts'
import {
  removeOldSharedBotHomes,
  type SharedBotHomeCleanupDeps
} from '../bots/shared-with-me/shared-bot-home-cleanup'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { teamSharingOn } from '../bots/team-share/team-sharing-switch'
import { getActiveOrcaProfileAccount } from '../orca-profiles/cloud-auth/active-team-capabilities'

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
  const send = (state: SharedBotHostsState): void => {
    hosts.phones.noteListed(args.phoneSharesChanged)
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.webContents.isDestroyed()) {
        window.webContents.send('sharedBotHosts:changed', state)
      }
    }
  }
  setSharedBotAnswerTranslator(translateMain)
  // Current before the connector runs too, and never null only for being fenced to quit.
  const account = () => (args.cloud()?.isSigningOut() ? null : getActiveOrcaProfileAccount())
  let watchedCloud: ConnectorCloud | null = null
  const cloud = (): ConnectorCloud | null => {
    const current = args.cloud()
    if (current && current !== watchedCloud) {
      watchedCloud = current
      current.onAccountSwitched((nextAccount) => {
        if (!args.isFenced()) {
          void hosts.leaveOtherAccounts(nextAccount).then(() => {
            if (!args.isFenced()) {
              send(hosts.state())
              void hosts.refresh()
            }
          })
        }
      })
    }
    return current
  }
  const hosts = createSharedBotHosts({
    userDataPath: args.userDataPath,
    cloud,
    account,
    ownAgents: args.ownAgents,
    publish: send,
    retireEnded: retireStateOfEndedSharedHosts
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
  setSharedHostsOwner(hosts)
  // Started after it, so no refresh rewrites a share while its old home is removed.
  followSharedBotHosts(hosts, {
    cloud,
    isFenced: args.isFenced,
    onOwnKeyReady: args.onOwnKeyReady,
    before: () =>
      hosts
        .ready()
        .then(async () => {
          await removeOldSharedBotHomes({
            ...args.homes,
            userDataPath: args.userDataPath,
            store: hosts.store
          })
          const current = account()
          if (current) {
            await hosts.leaveOtherAccounts(current)
          }
        })
        .catch((error: unknown) => console.warn('[shared-agents] old home cleanup failed', error)),
    changed: () => void hosts.ready().then(() => send(hosts.state()))
  })
  cloud()
  return hosts
}
