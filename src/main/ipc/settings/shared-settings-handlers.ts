import { AGENT_HOOK_NOTICE_CHANNEL } from '#shared/agent-hook-listener/configuration/agent-hook-notice'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import {
  isPerfNoticeOff,
  PERF_NOTICE_IDS,
  type PerfNoticeId,
  withPerfNoticeOff
} from '#shared/perf-notices/perf-notice-settings'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { AgentHookEditResult } from '../../agent-hooks/installation/agent-hook-settings-transition'
import { managedAgentHookEvents } from '../../agent-hooks/installation/managed-agent-hook-status-report'
import {
  sharedCodexServersEnabled,
  withEffectiveSharedCodexServersSetting
} from '../../codex/app-server/shared-servers/codex-shared-server-rollout'
import { keepMainRecordedPREntries } from '../../github/pull-requests/refresh/main-recorded-pr-entries'
import {
  mergeRendererGitHubCacheSave,
  recordRendererGitHubCacheSnapshot
} from '../../github/cache/renderer-github-cache-save'
import type { Store } from '../../persistence/loading-store/store'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { readSettingsWithRuntimeEnvironmentPreference } from '../../runtime/environments/catalog/runtime-environment-preference'

type SettledSettingsReader = {
  pendingRailSaves: Set<Promise<GlobalSettings>>
  readSettledSettings: () => Promise<GlobalSettings>
}

function withoutClaudeUsers<T extends Partial<GlobalSettings>>(settings: T): T {
  const accounts = settings.claudeManagedAccounts?.map((row) => ({ ...row, claudeUser: undefined }))
  return accounts ? { ...settings, claudeManagedAccounts: accounts } : settings
}

/** The settings a window may read. */
export function windowSettings(settings: GlobalSettings): GlobalSettings {
  return withoutClaudeUsers(withEffectiveSharedCodexServersSetting(settings))
}

export function settingsChangedPayload(
  updates: Partial<GlobalSettings>,
  settings: GlobalSettings
): Partial<GlobalSettings> {
  const shown = withoutClaudeUsers(updates)
  return 'experimentalSharedCodexServers' in updates ||
    'experimentalSharedCodexServersUserSet' in updates
    ? { ...shown, experimentalSharedCodexServers: sharedCodexServersEnabled(settings) }
    : shown
}

/** Registers the settings and GitHub cache IPC that main and the backend answer identically. */
export function registerSharedSettingsHandlers(
  store: Store,
  registrar: IpcHandleRegistrar,
  { registryRoot }: { registryRoot: () => string }
): SettledSettingsReader {
  // A paired enable is visible in memory before the writer can confirm or roll it back.
  const pendingRailSaves = new Set<Promise<GlobalSettings>>()
  const readSettledSettings = async (): Promise<GlobalSettings> => {
    while (pendingRailSaves.size) {
      await Promise.allSettled(pendingRailSaves)
    }
    return windowSettings(store.getSettings())
  }

  registrar.handle('settings:get', async () => {
    await readSettingsWithRuntimeEnvironmentPreference(store, registryRoot())
    return readSettledSettings()
  })

  registrar.handle(
    'settings:set-perf-notice-off',
    (_event, args: { id: PerfNoticeId; off: boolean }) => {
      if (!args || !PERF_NOTICE_IDS.includes(args.id) || typeof args.off !== 'boolean') {
        throw new Error('Invalid performance notice preference')
      }
      const current = store.getSettings()
      if (isPerfNoticeOff(current, args.id) !== args.off) {
        // The same broadcast updates the sender and peers even if the sender never receives the reply.
        store.updateSettings(
          { perfNoticesOff: withPerfNoticeOff(current, args.id, args.off) },
          { notifyListeners: true }
        )
      }
    }
  )

  registrar.handle(
    'settings:update-pr-bot-author-override',
    async (event, args: { author: string; isBot: boolean }) => {
      const { applyPRBotAuthorOverride } =
        await import('#shared/source-control/review-comments/pr-bot-author-overrides')
      const current = store.getSettings().prBotAuthorOverrides
      const next = applyPRBotAuthorOverride(current, args.author, args.isBot)
      store.updateSettings(
        { prBotAuthorOverrides: next },
        { notifyListeners: true, originWebContentsId: event.sender.id }
      )
      return readSettledSettings()
    }
  )

  registrar.handle(
    'settings:set-active-runtime-environment-preference',
    async (event, args: { environmentId?: unknown }): Promise<GlobalSettings> => {
      const requestedEnvironmentId = args?.environmentId
      if (requestedEnvironmentId !== null && typeof requestedEnvironmentId !== 'string') {
        throw new Error('Invalid default host for new projects')
      }
      const requestedId = requestedEnvironmentId?.trim() || null
      let environmentId: string | null = null
      if (requestedId !== null) {
        const { resolveEnvironment } =
          await import('#shared/remote-runtime/host-store/runtime-environment-store')
        environmentId = (await resolveEnvironment(registryRoot(), requestedId)).id
      }
      store.updateSettings(
        { activeRuntimeEnvironmentId: environmentId },
        { notifyListeners: true, originWebContentsId: event.sender.id }
      )
      return readSettledSettings()
    }
  )

  registrar.handle('cache:getGitHub', (event) => {
    const cache = store.getGitHubCache()
    recordRendererGitHubCacheSnapshot(store, event?.sender?.id, cache)
    return cache
  })
  registrar.handle('cache:setGitHub', (event, args: { cache: PersistedState['githubCache'] }) => {
    const current = store.getGitHubCache()
    const merged = mergeRendererGitHubCacheSave(store, event?.sender?.id, current, args.cache)
    if (merged === current) {
      return
    }
    store.setGitHubCache(keepMainRecordedPREntries(store, merged, current))
  })

  return { pendingRailSaves, readSettledSettings }
}

export function registerSharedAgentHookSettingsHandlers(
  store: Store,
  registrar: IpcHandleRegistrar,
  broadcastChanged: () => void
): () => void {
  managedAgentHookEvents.on('changed', broadcastChanged)
  registrar.handle('settings:set-agent-hook-enabled', async (_event, args: unknown) => {
    const { setAgentHookRow } =
      await import('../../agent-hooks/installation/agent-hook-enable-result')
    return setAgentHookRow(store, args)
  })
  registrar.handle('settings:get-agent-hook-rows', async (_event, agents: unknown) => {
    const { readAgentHookRows } =
      await import('../../agent-hooks/installation/agent-hook-enable-result')
    return readAgentHookRows(store, agents)
  })
  return () => {
    managedAgentHookEvents.off('changed', broadcastChanged)
  }
}

export async function deliverAgentHookSettingsEditNotice(
  store: Store,
  sender: { isDestroyed(): boolean; send(channel: string, ...args: unknown[]): void },
  edit: {
    sanitizedArgs: Partial<GlobalSettings>
    before: GlobalSettings
    result: GlobalSettings
    hookResult?: AgentHookEditResult
  }
): Promise<void> {
  if (!edit.hookResult) {
    return
  }
  const { noteAgentHookSettingsEdit } =
    await import('../../agent-hooks/installation/first-cli-launch-hook-notice')
  const turnedOn = edit.sanitizedArgs.agentStatusHooksEnabled === true
  const finish = noteAgentHookSettingsEdit(store, edit.before, edit.result, turnedOn)
  void edit.hookResult.then((statuses) =>
    finish(statuses, (next) => {
      if (!sender.isDestroyed()) {
        sender.send(AGENT_HOOK_NOTICE_CHANNEL, next)
      }
    })
  )
}
