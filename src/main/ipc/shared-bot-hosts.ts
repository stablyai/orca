// Window-only: this desktop's view of the agents shared with its Orca account. Their hosts are reached
// as paired servers through runtimeEnvironments (shared-host-keys.ts); this computer's own phones only
// ask for keys of their own (bots-share-phone.ts).
import { BrowserWindow, ipcMain } from 'electron'
import { z } from 'zod'
import { BotShareIdSchema } from '../../shared/bots/bot-team-shares'
import type { SharedBotHostsState } from '../../shared/bots/shared-bot-hosts'
import type { ConnectorCloud } from '../connector-cloud/connector-cloud'
import type { SharedBotHosts } from '../bots/shared-with-me/shared-bot-hosts'
import { SwitchedSharedBotHosts } from '../bots/shared-with-me/switched-shared-bot-hosts'
import { sharedBotsCloud } from '../bots/shared-with-me/shared-bots-cloud'
import {
  reportingSharedBotsCloud,
  SharedBotHostFailures
} from '../bots/shared-with-me/shared-bot-host-failures'
import { setSharedHostsOwner } from './runtime-environments/requests/runtime-environment-shared-hosts'
import { retireRuntimeEnvironmentStatusOwner } from './runtime-environments/connections/runtime-environment-request-connections'
import { retireStateOfEndedSharedHosts } from './runtime-environments/runtime-environments'
import { onRuntimeEnvironmentCatalogChanged } from './runtime-environments/catalog/runtime-environment-catalog-broadcast'
import { listEnvironments } from '../../shared/remote-runtime/host-store/runtime-environment-store'
import { canonicalHostKeyB64 } from '../../shared/remote-runtime/host-catalog/runtime-environment-host-key-match'
import { isGatedOffWslHost } from '../wsl/host-lifecycle/wsl-host-gate'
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

let stopPairedHostKeysWatch: (() => void) | null = null

function sameKeySet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) {
    return false
  }
  for (const key of a) {
    if (!b.has(key)) {
      return false
    }
  }
  return true
}

async function readPairedHostKeys(userDataPath: string): Promise<Set<string> | null> {
  try {
    const environments = (await listEnvironments(userDataPath)).filter(
      (environment) => !isGatedOffWslHost(environment)
    )
    const keys = new Set<string>()
    for (const environment of environments) {
      for (const endpoint of environment.endpoints) {
        const canonical = canonicalHostKeyB64(endpoint.publicKeyB64)
        if (canonical) {
          keys.add(canonical)
        }
      }
    }
    return keys
  } catch {
    return null
  }
}

export function registerSharedBotHostsHandlers(args: {
  userDataPath: string
  cloud: () => ConnectorCloud | null
  homes: Pick<SharedBotHomeCleanupDeps, 'folderWorkspaceIds' | 'deleteFolderWorkspace'>
  /** The list this computer's phones read (sharedBots.phone.list) changed. */
  phoneSharesChanged: () => void
}): SharedBotHosts {
  stopPairedHostKeysWatch?.()
  let pairedHostKeys = new Set<string>()
  let initialKeysLoad: Promise<void> | null = null
  let initialKeysRetry: ReturnType<typeof setTimeout> | null = null
  let syncingKeys: Promise<void> | null = null
  let syncKeysAgain = false
  // Separate from `syncPairedHostKeys` so `hosts.ready()` never waits on a reconcile that waits on `ready()`.
  const loadInitialPairedHostKeys = (): Promise<void> =>
    (initialKeysLoad ??= readPairedHostKeys(args.userDataPath).then((keys) => {
      if (keys) {
        pairedHostKeys = keys
      } else {
        // Retry once after a transient startup read error without blocking `hosts.ready()`.
        initialKeysRetry = setTimeout(() => {
          initialKeysRetry = null
          void syncPairedHostKeys()
        }, 2_000)
        initialKeysRetry.unref?.()
      }
    }))
  const syncPairedHostKeys = (): Promise<void> => {
    if (syncingKeys) {
      syncKeysAgain = true
      return syncingKeys
    }
    const run = async (): Promise<void> => {
      try {
        await loadInitialPairedHostKeys()
        while (true) {
          syncKeysAgain = false
          const next = await readPairedHostKeys(args.userDataPath)
          if (next && !sameKeySet(pairedHostKeys, next)) {
            const previous = pairedHostKeys
            pairedHostKeys = next
            await hosts.reconcilePairedHostKeys(previous)
          }
          if (!syncKeysAgain) {
            return
          }
        }
      } finally {
        syncingKeys = null
      }
    }
    syncingKeys = run()
    return syncingKeys
  }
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
      invites: args.cloud()?.invites ?? null,
      account: () => args.cloud()?.signedInAccount() ?? null,
      connectorOrigin: () => args.cloud()?.origin() ?? null,
      publish: send,
      pairedHostKeys: () => pairedHostKeys,
      pairedHostKeysReady: loadInitialPairedHostKeys,
      retireStatusOwner: retireRuntimeEnvironmentStatusOwner
    },
    teamSharingOn
  )
  const stopCatalogWatch = onRuntimeEnvironmentCatalogChanged(() => void syncPairedHostKeys())
  stopPairedHostKeysWatch = () => {
    stopCatalogWatch()
    if (initialKeysRetry) {
      clearTimeout(initialKeysRetry)
      initialKeysRetry = null
    }
  }
  const channels = [
    'sharedBotHosts:list',
    'sharedBotHosts:sendAgain',
    'sharedBotHosts:accept',
    'sharedBotHosts:decline'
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
  setSharedHosts(
    keptSharedHostRegistry(
      hosts.store,
      () => hosts.listed(),
      () => hosts.ready(),
      teamSharingOn,
      () => hosts.active()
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
  if (teamSharingOn()) {
    start()
  }
  onTeamSharingSwitched((on) => {
    if (on) {
      start()
    } else {
      hosts.stop()
      args.cloud()?.invites.stop()
    }
    void hosts.ready().then(() => send(hosts.state()))
  })
  return hosts
}
