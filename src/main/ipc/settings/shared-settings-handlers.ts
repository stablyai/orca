import { withClaudeProjectAccount } from '../../../shared/agent-accounts/claude/claude-chat-account'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import {
  isPerfNoticeOff,
  PERF_NOTICE_IDS,
  type PerfNoticeId,
  withPerfNoticeOff
} from '../../../shared/perf-notices/perf-notice-settings'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import {
  sharedCodexServersEnabled,
  withEffectiveSharedCodexServersSetting
} from '../../codex/app-server/shared-servers/codex-shared-server-rollout'
import { keepMainRecordedPREntries } from '../../github/pull-requests/refresh/main-recorded-pr-entries'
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
    'settings:set-claude-project-account',
    (_event, args: { projectId: string; account: string | null }) => {
      const ok = (v: unknown): boolean => typeof v === 'string' && v.length > 0 && v.length <= 512
      if (!args || !ok(args.projectId) || !(args.account === null || ok(args.account))) {
        throw new Error('Invalid Claude project account')
      }
      // Read and written in one step here, so two windows cannot replace each other's projects.
      const current = store.getSettings().claudeAccountByProject
      store.updateSettings(
        { claudeAccountByProject: withClaudeProjectAccount(current, args.projectId, args.account) },
        { notifyListeners: true }
      )
    }
  )

  registrar.handle(
    'settings:update-pr-bot-author-override',
    async (event, args: { author: string; isBot: boolean }) => {
      const { applyPRBotAuthorOverride } =
        await import('../../../shared/source-control/review-comments/pr-bot-author-overrides')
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
          await import('../../../shared/remote-runtime/host-store/runtime-environment-store')
        environmentId = (await resolveEnvironment(registryRoot(), requestedId)).id
      }
      store.updateSettings(
        { activeRuntimeEnvironmentId: environmentId },
        { notifyListeners: true, originWebContentsId: event.sender.id }
      )
      return readSettledSettings()
    }
  )

  registrar.handle('cache:getGitHub', () => store.getGitHubCache())
  registrar.handle('cache:setGitHub', (_event, args: { cache: PersistedState['githubCache'] }) => {
    store.setGitHubCache(keepMainRecordedPREntries(store, args.cache, store.getGitHubCache()))
  })

  return { pendingRailSaves, readSettledSettings }
}
