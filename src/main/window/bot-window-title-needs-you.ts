import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '#shared/orca-profiles/orca-cloud-team-policy'
import {
  MAIN_WINDOW_KEY,
  claimedBotHomesOf,
  workspaceIdentityOf
} from '#shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { onTeamFeatureBlockChanged } from '../orca-profiles/cloud-auth/active-team-capabilities'
import type { RuntimeEvents } from '../runtime/events/runtime-events-contract'
import type { RuntimeBotsPart } from '../runtime/agent-session/runtime-bots-part'
import type { RuntimeWindowPart } from '../runtime/window-ownership/runtime-window-part'
import type { WindowTitleStatusCoordinator } from './window-title-status'

const BOT_NEEDS_YOU_PREFIX = 'bot-needs-you/'

export type BotWindowTitleNeedsYouRuntime = {
  readonly parts: {
    readonly events: { readonly clientEvents: Pick<RuntimeEvents['clientEvents'], 'on'> }
    readonly bots: Pick<RuntimeBotsPart, 'onBotsWritten'> & {
      readonly botItems: Pick<RuntimeBotsPart['botItems'], 'needsYouCounts'>
      readonly records: {
        enabled(): boolean
        list(): readonly { readonly id: string; readonly folderWorkspaceId: string }[]
      }
    }
    readonly window: {
      readonly windowOwnership: Pick<
        RuntimeWindowPart['windowOwnership'],
        'claimsSnapshot' | 'ownerOf' | 'hasSecondaryClaims'
      >
    }
  }
}

/** Keep popped-out bot window OS titles synced with bot renames and Needs-you attention counts.
 * Never sets a bot Needs-you glyph on the main window. */
export function installBotWindowTitleNeedsYouSync(
  runtime: BotWindowTitleNeedsYouRuntime,
  coordinator: Pick<
    WindowTitleStatusCoordinator,
    'recordPaneStatus' | 'clearPaneStatus' | 'invalidateBaseTitles'
  >
): { syncOnOwnershipChanged(): void; dispose(): void } {
  const { windowOwnership } = runtime.parts.window
  let disposed = false
  let seeded = false
  let lastCounts: Readonly<Record<string, number>> | null = null
  const trackedKeys = new Set<string>()

  const claimedHomes = () => claimedBotHomesOf(windowOwnership.claimsSnapshot().claims)

  const clearAll = (): void => {
    for (const key of trackedKeys) {
      coordinator.clearPaneStatus(key)
    }
    trackedKeys.clear()
  }

  const syncCounts = (counts: Readonly<Record<string, number>>): void => {
    lastCounts = counts
    const homes = claimedHomes()
    if (!runtime.parts.bots.records.enabled() || homes.size === 0) {
      clearAll()
      return
    }
    const activeKeys = new Set<string>()
    for (const bot of runtime.parts.bots.records.list()) {
      const home = workspaceIdentityOf(
        LOCAL_EXECUTION_HOST_ID,
        folderWorkspaceKey(bot.folderWorkspaceId)
      )
      if (!homes.has(home) || windowOwnership.ownerOf(home) === MAIN_WINDOW_KEY) {
        continue
      }
      const key = `${BOT_NEEDS_YOU_PREFIX}${bot.id}`
      if ((counts[bot.id] ?? 0) > 0) {
        activeKeys.add(key)
        trackedKeys.add(key)
        coordinator.recordPaneStatus(key, home, 'attention')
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
      claimedHomes().size === 0 ||
      !runtime.parts.bots.records.enabled() ||
      runtime.parts.bots.records.list().length === 0
    ) {
      return
    }
    seeded = true
    void runtime.parts.bots.botItems
      .needsYouCounts(Date.now())
      .then((result) => {
        if (!disposed && result) {
          syncCounts(result.counts)
        }
      })
      .catch(() => {})
  }

  const syncOnOwnershipChanged = (): void => {
    const homes = claimedHomes()
    if (!runtime.parts.bots.records.enabled() || homes.size === 0) {
      clearAll()
      return
    }
    if (lastCounts !== null) {
      syncCounts(lastCounts)
    }
    seedOnce()
  }

  seedOnce()

  const unsubscribeBotsWritten = runtime.parts.bots.onBotsWritten(() => {
    const liveBotKeys = new Set(
      runtime.parts.bots.records.list().map((bot) => `${BOT_NEEDS_YOU_PREFIX}${bot.id}`)
    )
    for (const staleKey of trackedKeys) {
      if (!liveBotKeys.has(staleKey)) {
        trackedKeys.delete(staleKey)
        coordinator.clearPaneStatus(staleKey)
      }
    }
    if (windowOwnership.hasSecondaryClaims()) {
      coordinator.invalidateBaseTitles()
    }
  })

  const unsubscribeClientEvents = runtime.parts.events.clientEvents.on(
    (event) => {
      if (event.type === 'botsChanged' && event.needsYou) {
        syncCounts(event.needsYou.counts)
      } else if (
        event.type === 'settingsChanged' &&
        event.keys.includes('botsEnabled') &&
        !runtime.parts.bots.records.enabled()
      ) {
        clearAll()
      }
    },
    { consumesTerminalSideEffects: false }
  )

  const unsubscribeTeamPolicy = onTeamFeatureBlockChanged(
    ORCA_CLOUD_TEAM_POLICY_FLAGS.bots,
    (blocked) => {
      if (blocked) {
        clearAll()
      }
    }
  )

  return {
    syncOnOwnershipChanged,
    dispose: () => {
      disposed = true
      unsubscribeBotsWritten()
      unsubscribeClientEvents()
      unsubscribeTeamPolicy()
      clearAll()
    }
  }
}
