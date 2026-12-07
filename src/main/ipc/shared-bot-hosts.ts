// Window-only: this desktop's view of the agents shared with its Orca account. Their hosts are reached
// as paired servers through runtimeEnvironments (shared-host-keys.ts); this computer's own phones only
// ask for keys of their own (bots-share-phone.ts).
import { BrowserWindow, ipcMain } from 'electron'
import { z } from 'zod'
import { BotShareIdSchema } from '../../shared/bots/bot-team-shares'
import type { SharedBotHostsState } from '../../shared/bots/shared-bot-hosts'
import type { ConnectorCloud } from '../connector-cloud/connector-cloud'
import { SwitchedSharedBotHosts } from '../bots/shared-with-me/switched-shared-bot-hosts'
import { sharedBotsCloud } from '../bots/shared-with-me/shared-bots-cloud'
import {
  reportingSharedBotsCloud,
  SharedBotHostFailures
} from '../bots/shared-with-me/shared-bot-host-failures'
import { setSharedHostsOwner } from './runtime-environments/requests/runtime-environment-shared-hosts'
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

const PAIRED_KEY_RETRY_DELAYS_MS = [2_000, 4_000, 8_000, 16_000, 32_000] as const

let stopPairedHostKeysWatch: (() => void) | null = null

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
}): SwitchedSharedBotHosts {
  stopPairedHostKeysWatch?.()
  let pairedHostKeys: ReadonlySet<string> = new Set()
  let keysRetry: ReturnType<typeof setTimeout> | null = null
  let retryAttempt = 0
  let keysActive = teamSharingOn()
  const cancelRetry = (): void => {
    clearTimeout(keysRetry ?? undefined)
    keysRetry = null
  }
  const scheduleRetry = (): void => {
    if (!keysActive || !teamSharingOn() || retryAttempt >= PAIRED_KEY_RETRY_DELAYS_MS.length) {
      return
    }
    cancelRetry()
    keysRetry = setTimeout(() => {
      keysRetry = null
      void syncPairedHostKeys(false)
    }, PAIRED_KEY_RETRY_DELAYS_MS[retryAttempt++])
    keysRetry.unref?.()
  }
  const applyKeys = (keys: Set<string> | null): boolean => {
    if (!keysActive || !teamSharingOn()) {
      return false
    }
    if (!keys) {
      scheduleRetry()
      return false
    }
    retryAttempt = 0
    cancelRetry()
    pairedHostKeys = keys
    return true
  }
  // Apart from later reads, so `hosts.ready()` never waits on work that waits on `ready()`.
  const firstKeys: Promise<void> = keysActive
    ? readPairedHostKeys(args.userDataPath).then((keys) => {
        applyKeys(keys)
      })
    : Promise.resolve()
  // Settles right after `applyKeys` (never after `pairedHostKeysChanged`), so `list` has no cycle.
  let keysReady: Promise<void> = firstKeys
  let settleKeysReady: () => void = () => {}
  let keysRead: Promise<void> = firstKeys
  // One read at a time, in order, so an older catalog never lands last.
  const syncPairedHostKeys = (resetRetries = true, gateList = false): Promise<void> => {
    if (!keysActive || !teamSharingOn()) {
      return Promise.resolve()
    }
    if (resetRetries) {
      retryAttempt = 0
      cancelRetry()
    }
    let settleBarrier = (): void => {}
    if (gateList) {
      settleKeysReady()
      keysReady = new Promise<void>((resolve) => {
        settleBarrier = resolve
      })
      settleKeysReady = settleBarrier
    }
    return (keysRead = keysRead
      .then(async () => {
        const applied =
          keysActive && teamSharingOn() && applyKeys(await readPairedHostKeys(args.userDataPath))
        settleBarrier()
        if (applied) {
          await hosts.pairedHostKeysChanged()
        }
      })
      .catch(() => {
        settleBarrier()
      }))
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
      pairedHostKeysReady: () => firstKeys,
      onStop: () => {
        keysActive = false
        cancelRetry()
        settleKeysReady()
      }
    },
    teamSharingOn
  )
  const stopCatalogWatch = onRuntimeEnvironmentCatalogChanged(() => void syncPairedHostKeys())
  const channels = [
    'sharedBotHosts:list',
    'sharedBotHosts:sendAgain',
    'sharedBotHosts:accept',
    'sharedBotHosts:decline'
  ]
  for (const channel of channels) {
    ipcMain.removeHandler(channel)
  }
  // Answered once the kept shares and paired keys are loaded, so the window never flashes a duplicate.
  ipcMain.handle('sharedBotHosts:list', async () => {
    await Promise.all([hosts.ready(), keysReady])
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
      () => hosts.listed(true)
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
  const stopSharingWatch = onTeamSharingSwitched((on) => {
    if (on) {
      keysActive = true
      void syncPairedHostKeys(true, true)
      start()
    } else {
      hosts.stop()
      args.cloud()?.invites.stop()
    }
    void Promise.all([hosts.ready(), keysReady]).then(() => send(hosts.state()))
  })
  stopPairedHostKeysWatch = () => {
    stopCatalogWatch()
    stopSharingWatch()
    keysActive = false
    cancelRetry()
    settleKeysReady()
  }
  return hosts
}
