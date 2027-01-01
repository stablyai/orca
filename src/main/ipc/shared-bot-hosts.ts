// Window-only: this desktop's view of the agents shared with its Orca account. Their hosts are reached
// as paired servers through runtimeEnvironments (shared-host-keys.ts); this computer's own phones only
// ask for keys of their own (rpc/methods/bots/sharing/share-phone.ts).
import type { IpcHandleRegistrar } from './lazy-ipc-group'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { broadcastToAllWindows } from '../host/full-window-broadcast-port'
import {
  getActiveOrcaProfileAccount,
  isActiveTeamSessionUnreadable
} from '../orca-profiles/cloud-auth/active-team-capabilities'
import { z } from 'zod'
import { BotShareIdSchema } from '#shared/bots/sharing/bot-team-shares'
import type { SharedBotHostsState } from '#shared/bots/shared-with-me/shared-bot-hosts'
import type { ConnectorCloud } from '../connector-cloud/connector-cloud'
import {
  closeSharedHosts,
  retireStateOfEndedSharedHosts
} from '../runtime/environments/saved-runtime-environments'
import { translateMain } from '../i18n/main-i18n'
import { setSharedBotAnswerTranslator } from '../bots/shared-with-me/shared-bot-host-answers'
import type { SharedBotHosts } from '../bots/shared-with-me/shared-bot-hosts'
import { setSharedBotHostSidebarOrder } from '../bots/shared-with-me/shared-bot-mine-apply'
import {
  createSharedBotHosts,
  followSharedBotHosts
} from '../bots/shared-with-me/shared-bot-hosts-install'
import { setSharedHostsOwner } from '../bots/shared-with-me/runtime-environment-shared-hosts'
import { removeOldSharedBotHomes } from '../bots/shared-with-me/shared-bot-home-cleanup'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { clearPairedTeammateViews } from '#shared/remote-runtime/pairing/paired-teammate-views'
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
  const getCloud = () => runtime.parts.bots.getConnectorCloud()
  const sharing = () =>
    backendLifetime && isActiveTeamSessionUnreadable() ? null : teamSharingOn()
  const send = (state: SharedBotHostsState): void => {
    if (backendLifetime?.aborted || sharing() === null) {
      return
    }
    hosts.phones.noteListed(() => runtime.parts.bots.notifySharedBotsChanged())
    broadcastToAllWindows('sharedBotHosts:changed', state)
  }
  setSharedBotAnswerTranslator(translateMain)
  // Current before the connector runs too, and never null only for being fenced to quit.
  const account = () => (getCloud()?.isSigningOut() ? null : getActiveOrcaProfileAccount())
  const closeBackendViews = () =>
    closeSharedHosts(new Set(hosts.store.list().map((entry) => entry.environmentId)))
  let watchedCloud: ConnectorCloud | null = null
  const cloud = (): ConnectorCloud | null => {
    const current = getCloud()
    if (current && current !== watchedCloud) {
      watchedCloud = current
      current.onAccountSwitched((nextAccount) => {
        if (backendLifetime?.aborted || args.isFenced()) {
          return
        }
        if (backendLifetime) {
          closeBackendViews()
        }
        void hosts.leaveOtherAccounts(nextAccount).then(() => {
          if (!backendLifetime?.aborted && !args.isFenced()) {
            send(hosts.state())
            if (sharing()) {
              void hosts.refresh()
            }
          }
        })
      })
    }
    return current
  }
  const hosts = createSharedBotHosts({
    userDataPath: args.userDataPath,
    cloud,
    account,
    ownAgents: () => ({
      bots: store.getBots(),
      hostKey: runtime.parts.host.botShareDevices?.getE2EEPublicKey() ?? null
    }),
    publish: send,
    retireEnded: retireStateOfEndedSharedHosts
  })
  const channels = [
    'sharedBotHosts:list',
    'sharedBotHosts:sendAgain',
    'sharedBotHosts:accept',
    'sharedBotHosts:decline',
    'sharedBotHosts:dialHeldNow',
    'sharedBotHosts:setSidebarOrder',
    'sharedBotHosts:removeEnded'
  ]
  for (const channel of channels) {
    registrar.removeHandler?.(channel)
  }
  // Answered once the kept shares are loaded, so the window never reads an empty list as "none".
  registrar.handle('sharedBotHosts:list', async () => {
    await hosts.ready()
    if (backendLifetime?.aborted || sharing() === null) {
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
  registrar.handle('sharedBotHosts:removeEnded', (_event, raw: unknown) =>
    hosts.removeEnded(HostArgs.parse(raw).environmentId)
  )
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
  setSharedHostsOwner(hosts, backendLifetime)
  if (backendLifetime) {
    const unsubscribe = onTeamSharingSwitched((on) => {
      if (!on) {
        clearPairedTeammateViews()
        closeBackendViews()
      }
    })
    backendLifetime.addEventListener('abort', unsubscribe, { once: true })
  }
  // Started after it, so no refresh rewrites a share while its old home is removed.
  const stopFollowing = followSharedBotHosts(hosts, {
    cloud,
    isFenced: args.isFenced,
    sharing,
    onOwnKeyReady: (listener) => runtime.parts.bots.onBotShareHostKeyReady(listener),
    before: () =>
      hosts
        .ready()
        .then(async () => {
          await removeOldSharedBotHomes({
            folderWorkspaceIds: () => store.getFolderWorkspaces().map((home) => home.id),
            deleteFolderWorkspace: (id) =>
              runtime.deleteFolderWorkspace(id, { discardUnsavedDrafts: true }),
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
  backendLifetime?.addEventListener('abort', stopFollowing, { once: true })
  // A share made while this window was in the background shows on return, not at the next idle read.
  let readOnFocusAt = 0
  args.onFocus(() => {
    // The invite wake already said whether anything changed.
    if (cloud()?.invites.up) {
      return
    }
    if (Date.now() - readOnFocusAt >= SHARED_BOT_HOSTS_FOCUS_READ_GAP_MS) {
      readOnFocusAt = Date.now()
      void hosts.refresh()
    }
  })
  cloud()
  return hosts
}

const SHARED_BOT_HOSTS_FOCUS_READ_GAP_MS = 60_000
