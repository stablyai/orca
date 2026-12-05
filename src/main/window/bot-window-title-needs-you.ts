import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { workspaceIdentityOf } from '../../shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { WindowTitleStatusCoordinator } from './window-title-status'

const BOT_NEEDS_YOU_PREFIX = 'bot-needs-you/'

/** Keep bot window OS titles synced with bot renames and Needs-you attention counts. */
export function installBotWindowTitleNeedsYouSync(
  runtime: OrcaRuntimeService,
  coordinator: WindowTitleStatusCoordinator
): { syncOnOwnershipChanged(): void; dispose(): void } {
  let disposed = false
  let seeded = false
  const trackedKeys = new Set<string>()

  const clearAll = (): void => {
    for (const key of trackedKeys) {
      coordinator.clearPaneStatus(key)
    }
    trackedKeys.clear()
  }

  const syncCounts = (counts: Readonly<Record<string, number>>): void => {
    if (!runtime.bots.enabled()) {
      clearAll()
      return
    }
    const activeKeys = new Set<string>()
    for (const bot of runtime.bots.list()) {
      const key = `${BOT_NEEDS_YOU_PREFIX}${bot.id}`
      if ((counts[bot.id] ?? 0) > 0) {
        activeKeys.add(key)
        trackedKeys.add(key)
        coordinator.recordPaneStatus(
          key,
          workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, folderWorkspaceKey(bot.folderWorkspaceId)),
          'attention'
        )
      }
    }
    for (const staleKey of trackedKeys) {
      if (!activeKeys.has(staleKey)) {
        trackedKeys.delete(staleKey)
        coordinator.clearPaneStatus(staleKey)
      }
    }
  }

  const seedOnce = (): void => {
    if (
      seeded ||
      !runtime.windowOwnership.hasSecondaryClaims() ||
      !runtime.bots.enabled() ||
      runtime.bots.list().length === 0
    ) {
      return
    }
    seeded = true
    void runtime.botItems
      .needsYouCounts(Date.now())
      .then((result) => {
        if (!disposed && result) {
          syncCounts(result.counts)
        }
      })
      .catch(() => {})
  }

  seedOnce()

  const unsubscribeBotsWritten = runtime.onBotsWritten(() => {
    const liveBotKeys = new Set(
      runtime.bots.list().map((bot) => `${BOT_NEEDS_YOU_PREFIX}${bot.id}`)
    )
    for (const staleKey of trackedKeys) {
      if (!liveBotKeys.has(staleKey)) {
        trackedKeys.delete(staleKey)
        coordinator.clearPaneStatus(staleKey)
      }
    }
    if (runtime.windowOwnership.hasSecondaryClaims()) {
      coordinator.invalidateBaseTitles()
    }
  })

  const unsubscribeClientEvents = runtime.onClientEvent(
    (event) => {
      if (event.type === 'botsChanged' && event.needsYou) {
        syncCounts(event.needsYou.counts)
      } else if (
        event.type === 'settingsChanged' &&
        event.keys.includes('botsEnabled') &&
        !runtime.bots.enabled()
      ) {
        clearAll()
      }
    },
    { consumesTerminalSideEffects: false }
  )

  return {
    syncOnOwnershipChanged: seedOnce,
    dispose: () => {
      disposed = true
      unsubscribeBotsWritten()
      unsubscribeClientEvents()
      clearAll()
    }
  }
}
