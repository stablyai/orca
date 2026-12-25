import { afterAll, describe, expect, it, vi } from 'vitest'
import * as rendererPlatform from '@/app-shell/platform/renderer-app-platform'
import * as webClient from '@/app-shell/platform/web-client-location'
import { setRendererUiLanguage, translate } from '@/i18n/i18n'
import { advanceTranslationResourceVersion } from '@/i18n/translation-resource-version'
import {
  getAccountsPaneSearchEntries,
  getAccountsZcodePlanSearchEntries
} from '../accounts/accounts-search'
import { getAdvancedNetworkSearchEntries } from '../advanced/network/advanced-network-search'
import { getAgentCacheTimerDurationSearchEntry } from '../agents/behavior/agent-cache-timer-search'
import { getAgentsPaneSearchEntries } from '../agents/agents-search'
import {
  getZcodeCliSetupSearchEntry,
  isZcodeCliSetupVisible
} from '../agents/launch/zcode-cli-setup-search'
import { getFloatingWorkspaceSearchEntries } from '../floating-workspaces/floating-workspace-search'
import { getInputPaneSearchEntries } from '../input/input-search'
import { getUnreadBadgeLabel } from '../notifications/local-notifications-search'
import {
  getNotificationsPaneSearchEntries,
  isLocalNotificationsPaneVisible
} from '../notifications/notifications-search'
import { buildSettingsNavigationMetadata } from '../navigation/useSettingsNavigationMetadata'
import { matchesSettingsSearch, scoreSettingsSearch } from '../search/settings-search'
import {
  getAutomaticUpdatesSearchEntry,
  getCheckForUpdatesSearchEntry,
  getRemoteServerUpdatesSearchEntry,
  getUpdateDelaySearchEntry,
  isUpdateDelaySettingVisible
} from '../updates/updates-search'
import {
  getGeneralNavigationSearchEntries,
  getGeneralPaneSearchEntries,
  getGeneralPreviewTabsSearchEntry,
  getGeneralUpdatesCardSearchEntries,
  getGeneralWorkspaceSettingKeywords
} from './general-search'
import { GENERAL_SETTING_ANCHORS } from './general-setting-anchors'

describe('Remaining settings search keywords and gates across locales', () => {
  afterAll(async () => {
    await setRendererUiLanguage('en')
  })

  it('matches German localized keywords and English fallbacks across migrated settings', async () => {
    await setRendererUiLanguage('de')

    expect(getGeneralWorkspaceSettingKeywords(GENERAL_SETTING_ANCHORS.folder)).toContain('Host')
    expect(getGeneralWorkspaceSettingKeywords(GENERAL_SETTING_ANCHORS.folder)).toContain(
      'Überschreiben'
    )
    expect(getGeneralWorkspaceSettingKeywords(GENERAL_SETTING_ANCHORS.nesting)).toContain(
      'verschachteln'
    )
    expect(getGeneralWorkspaceSettingKeywords(GENERAL_SETTING_ANCHORS.worktrees)).toContain(
      'Nicht-Orca'
    )
    expect(getGeneralWorkspaceSettingKeywords(GENERAL_SETTING_ANCHORS.worktrees)).toContain(
      'Anzeigen'
    )
    expect(getGeneralWorkspaceSettingKeywords(GENERAL_SETTING_ANCHORS.openIn)).toContain('Editor')

    expect(matchesSettingsSearch('Editor', [getGeneralPreviewTabsSearchEntry()])).toBe(true)
    expect(matchesSettingsSearch('Vorschau', getGeneralNavigationSearchEntries())).toBe(true)

    expect(matchesSettingsSearch('Verhalten', [getAutomaticUpdatesSearchEntry()])).toBe(true)
    expect(matchesSettingsSearch('aufschieben', [getUpdateDelaySearchEntry()])).toBe(true)
    expect(matchesSettingsSearch('Lieferkette', [getUpdateDelaySearchEntry()])).toBe(true)
    expect(matchesSettingsSearch('Alle aktualisieren', [getRemoteServerUpdatesSearchEntry()])).toBe(
      true
    )
    expect(matchesSettingsSearch('Versionshinweise', [getCheckForUpdatesSearchEntry()])).toBe(true)

    expect(matchesSettingsSearch('Zwischenablage', getInputPaneSearchEntries())).toBe(true)
    expect(matchesSettingsSearch('Proxy', getAdvancedNetworkSearchEntries())).toBe(true)
    expect(matchesSettingsSearch('Dauer', [getAgentCacheTimerDurationSearchEntry()])).toBe(true)
    expect(matchesSettingsSearch('Anmeldung', [getZcodeCliSetupSearchEntry()])).toBe(true)
    expect(matchesSettingsSearch('zcode', [getZcodeCliSetupSearchEntry()])).toBe(true)
  })

  it('matches Japanese and Korean localized keywords while preserving English terms', async () => {
    await setRendererUiLanguage('ja')

    expect(matchesSettingsSearch('ネスト', getGeneralPaneSearchEntries())).toBe(true)
    expect(matchesSettingsSearch('Orca 以外', getGeneralPaneSearchEntries())).toBe(true)
    expect(matchesSettingsSearch('サプライチェーン', [getUpdateDelaySearchEntry()])).toBe(true)
    expect(matchesSettingsSearch('延期', [getUpdateDelaySearchEntry()])).toBe(true)
    expect(matchesSettingsSearch('すべて更新', [getRemoteServerUpdatesSearchEntry()])).toBe(true)
    expect(matchesSettingsSearch('持続時間', [getAgentCacheTimerDurationSearchEntry()])).toBe(true)
    expect(matchesSettingsSearch('floating workspace', getFloatingWorkspaceSearchEntries())).toBe(
      true
    )
    expect(
      matchesSettingsSearch('browser', getFloatingWorkspaceSearchEntries({ includeBrowser: false }))
    ).toBe(false)
    expect(
      matchesSettingsSearch('browser', getFloatingWorkspaceSearchEntries({ includeBrowser: true }))
    ).toBe(true)

    await setRendererUiLanguage('ko')

    expect(matchesSettingsSearch('공급망', [getUpdateDelaySearchEntry()])).toBe(true)
    expect(matchesSettingsSearch('모두 업데이트', [getRemoteServerUpdatesSearchEntry()])).toBe(true)
    expect(matchesSettingsSearch('기간', [getAgentCacheTimerDurationSearchEntry()])).toBe(true)
    expect(matchesSettingsSearch('API 키', [getZcodeCliSetupSearchEntry()])).toBe(true)
    expect(matchesSettingsSearch('supply chain', [getUpdateDelaySearchEntry()])).toBe(true)
  })

  it('forwards conditional gates through buildSettingsNavigationMetadata and section helpers', async () => {
    const getSectionEntries = (
      sectionId: string,
      overrides: Partial<Parameters<typeof buildSettingsNavigationMetadata>[0]> = {}
    ) =>
      buildSettingsNavigationMetadata({
        isMac: true,
        isWindows: false,
        isWebClient: false,
        repos: [],
        ...overrides
      }).find((section) => section.id === sectionId)?.searchEntries ?? []

    await setRendererUiLanguage('de')

    // Automatic updates: desktop only
    expect(
      matchesSettingsSearch('Verhalten', getSectionEntries('general', { isWebClient: false }))
    ).toBe(true)
    expect(
      matchesSettingsSearch('Verhalten', getSectionEntries('general', { isWebClient: true }))
    ).toBe(false)

    // Update delay: gated by showUpdateDelay
    expect(
      matchesSettingsSearch('Lieferkette', getSectionEntries('general', { showUpdateDelay: true }))
    ).toBe(true)
    expect(
      matchesSettingsSearch('Lieferkette', getSectionEntries('general', { showUpdateDelay: false }))
    ).toBe(false)
    expect(
      matchesSettingsSearch(
        'Lieferkette',
        getGeneralUpdatesCardSearchEntries({ includeUpdateDelay: false })
      )
    ).toBe(false)

    // Remote server updates: gated by showRemoteServerUpdates
    expect(
      matchesSettingsSearch(
        'Alle aktualisieren',
        getSectionEntries('general', { showRemoteServerUpdates: true })
      )
    ).toBe(true)
    expect(
      matchesSettingsSearch(
        'Alle aktualisieren',
        getSectionEntries('general', { showRemoteServerUpdates: false })
      )
    ).toBe(false)

    // Agent cache timer duration: gated by promptCacheTimerEnabled
    expect(
      matchesSettingsSearch('Dauer', getSectionEntries('agents', { promptCacheTimerEnabled: true }))
    ).toBe(true)
    expect(
      matchesSettingsSearch(
        'Dauer',
        getSectionEntries('agents', { promptCacheTimerEnabled: false })
      )
    ).toBe(false)
    expect(
      matchesSettingsSearch(
        'Dauer',
        getAgentsPaneSearchEntries({ includeAgentCacheTimerDuration: false })
      )
    ).toBe(false)

    // ZCode CLI setup: gated by showZcodeCliSetup (defaults to !isWebClient)
    expect(
      matchesSettingsSearch(
        'GLM mit ZCode verwenden',
        getSectionEntries('accounts', { isWebClient: false })
      )
    ).toBe(true)
    expect(
      matchesSettingsSearch(
        'GLM mit ZCode verwenden',
        getSectionEntries('accounts', { isWebClient: true })
      )
    ).toBe(false)
    expect(
      matchesSettingsSearch(
        'GLM mit ZCode verwenden',
        getSectionEntries('accounts', { isWebClient: false, showZcodeCliSetup: false })
      )
    ).toBe(false)
    expect(
      matchesSettingsSearch('zcode', getAccountsZcodePlanSearchEntries({ includeCliSetup: false }))
    ).toBe(false)
    expect(
      matchesSettingsSearch('zcode', getAccountsPaneSearchEntries({ includeZcodeCliSetup: true }))
    ).toBe(true)

    // Floating workspace browser keyword: desktop only
    expect(
      matchesSettingsSearch(
        'browser',
        getSectionEntries('floating-workspace', {
          floatingWorkspaceInSettings: true,
          isWebClient: false
        })
      )
    ).toBe(true)
    expect(
      matchesSettingsSearch(
        'browser',
        getSectionEntries('floating-workspace', {
          floatingWorkspaceInSettings: true,
          isWebClient: true
        })
      )
    ).toBe(false)
  })

  it('evaluates update delay visibility consistently for local mode and team policy', () => {
    expect(isUpdateDelaySettingVisible(null, undefined)).toBe(true)
    expect(isUpdateDelaySettingVisible({ automaticUpdateMode: 'off' }, undefined)).toBe(false)
    expect(
      isUpdateDelaySettingVisible({ automaticUpdateMode: 'off' }, { forceUpdates: true })
    ).toBe(true)
    expect(
      isUpdateDelaySettingVisible({ automaticUpdateMode: 'off' }, { updateDelayDays: 3 })
    ).toBe(true)
    expect(
      isUpdateDelaySettingVisible({ automaticUpdateMode: 'auto' }, { disableUpdates: true })
    ).toBe(false)
    expect(
      isUpdateDelaySettingVisible(
        { automaticUpdateMode: 'auto' },
        { disableUpdates: true, minimumVersion: '2.0.0' }
      )
    ).toBe(true)
  })

  it('evaluates ZCode CLI setup visibility for default destination host and WSL vs remote scopes', async () => {
    const runtimeEnvironments: Parameters<typeof isZcodeCliSetupVisible>[0]['runtimeEnvironments'] =
      [
        {
          id: 'wsl-ubuntu',
          orcadDeployment: {
            kind: 'wsl',
            distro: 'Ubuntu',
            localPort: 45123,
            remotePort: 45124
          }
        },
        {
          id: 'remote-ssh',
          orcadDeployment: {
            kind: 'ssh',
            sshTargetId: 'ssh-target-1',
            sshTargetGeneration: 1,
            localPort: 45125,
            remotePort: 45126
          }
        }
      ]
    const localHost = { kind: 'local' as const }
    const wslHost = { kind: 'environment' as const, environmentId: 'wsl-ubuntu' }
    const remoteHost = { kind: 'environment' as const, environmentId: 'remote-ssh' }

    // Palette (omitted pickedHost) uses the default destination host.
    expect(
      isZcodeCliSetupVisible({
        isWebClient: false,
        defaultHost: localHost,
        runtimeEnvironments
      })
    ).toBe(true)
    expect(
      isZcodeCliSetupVisible({
        isWebClient: false,
        defaultHost: remoteHost,
        runtimeEnvironments
      })
    ).toBe(false)
    expect(
      isZcodeCliSetupVisible({
        isWebClient: false,
        defaultHost: wslHost,
        runtimeEnvironments
      })
    ).toBe(true)

    // Explicit host selection: WSL uses local account ownership, remote server excludes CLI setup.
    expect(
      isZcodeCliSetupVisible({
        isWebClient: false,
        pickedHost: wslHost,
        defaultHost: localHost,
        runtimeEnvironments
      })
    ).toBe(true)
    expect(
      isZcodeCliSetupVisible({
        isWebClient: false,
        pickedHost: remoteHost,
        defaultHost: localHost,
        runtimeEnvironments
      })
    ).toBe(false)
    expect(
      isZcodeCliSetupVisible({
        isWebClient: false,
        pickedHost: localHost,
        defaultHost: remoteHost,
        runtimeEnvironments
      })
    ).toBe(true)

    // Web clients never show local ZCode CLI setup.
    expect(
      isZcodeCliSetupVisible({
        isWebClient: true,
        pickedHost: localHost,
        defaultHost: localHost,
        runtimeEnvironments
      })
    ).toBe(false)
    expect(
      isZcodeCliSetupVisible({
        isWebClient: true,
        pickedHost: wslHost,
        defaultHost: wslHost,
        runtimeEnvironments
      })
    ).toBe(false)

    // End-to-end Accounts section search honors the resolved visibility flag.
    await setRendererUiLanguage('de')
    const wslAccountsEntries =
      buildSettingsNavigationMetadata({
        isMac: false,
        isWindows: true,
        isWebClient: false,
        repos: [],
        showZcodeCliSetup: isZcodeCliSetupVisible({
          isWebClient: false,
          pickedHost: wslHost,
          defaultHost: localHost,
          runtimeEnvironments
        })
      }).find((section) => section.id === 'accounts')?.searchEntries ?? []
    expect(matchesSettingsSearch('GLM mit ZCode verwenden', wslAccountsEntries)).toBe(true)

    const defaultRemoteAccountsEntries =
      buildSettingsNavigationMetadata({
        isMac: true,
        isWindows: false,
        isWebClient: false,
        repos: [],
        showZcodeCliSetup: isZcodeCliSetupVisible({
          isWebClient: false,
          defaultHost: remoteHost,
          runtimeEnvironments
        })
      }).find((section) => section.id === 'accounts')?.searchEntries ?? []
    expect(matchesSettingsSearch('GLM mit ZCode verwenden', defaultRemoteAccountsEntries)).toBe(
      false
    )
  })

  it('indexes taskbar aliases only for the local Linux badge across locales', async () => {
    const platform = vi.spyOn(rendererPlatform, 'getRendererAppPlatform').mockReturnValue('linux')
    const web = vi.spyOn(webClient, 'isWebClientLocation').mockReturnValue(false)
    const badge = (includeLocalNotifications = true) =>
      getNotificationsPaneSearchEntries({ includeLocalNotifications }).filter(
        (entry) => entry.title === getUnreadBadgeLabel(translate)
      )
    const score = (query: string) =>
      scoreSettingsSearch(query, badge(), { firstEntryIsPane: false })
    try {
      advanceTranslationResourceVersion()
      await setRendererUiLanguage('ru')
      expect(score('панель задач')).toBe(300)
      expect(score('taskbar')).toBe(300)
      for (const term of ['dock', 'badge', 'unread', 'док', 'значок', 'непрочитанное']) {
        expect(matchesSettingsSearch(term, badge())).toBe(true)
      }
      expect(badge(false)).toHaveLength(0)

      await setRendererUiLanguage('en')
      expect(badge()[0]?.title).toBe('Unread count on taskbar icon')
      expect(score('taskbar')).toBe(600)
      expect(score('панель задач')).toBe(0)
      await setRendererUiLanguage('ru')
      expect(score('панель задач')).toBe(300)

      web.mockReturnValue(true)
      expect(badge()).toHaveLength(0)
      web.mockReturnValue(false)
      platform.mockReturnValue('win32')
      expect(badge()).toHaveLength(0)
      platform.mockReturnValue('darwin')
      advanceTranslationResourceVersion()
      expect(matchesSettingsSearch('dock', badge())).toBe(true)
      expect(score('taskbar')).toBe(0)
      expect(score('панель задач')).toBe(0)
    } finally {
      platform.mockRestore()
      web.mockRestore()
      advanceTranslationResourceVersion()
    }
  })

  it('excludes local-only notification search entries on remote host scopes', async () => {
    await setRendererUiLanguage('en')
    const localHost = { kind: 'local' as const }
    const remoteHost = { kind: 'environment' as const, environmentId: 'remote-ssh' }

    const remoteNotificationsEntries =
      buildSettingsNavigationMetadata({
        isMac: true,
        isWindows: false,
        isWebClient: false,
        repos: [],
        showLocalNotifications: isLocalNotificationsPaneVisible({
          isWebClient: false,
          pickedHost: remoteHost,
          defaultHost: localHost
        })
      }).find((section) => section.id === 'notifications')?.searchEntries ?? []

    expect(matchesSettingsSearch('hidden workspaces', remoteNotificationsEntries)).toBe(false)
    expect(matchesSettingsSearch('Terminal bell', remoteNotificationsEntries)).toBe(true)

    const localNotificationsEntries =
      buildSettingsNavigationMetadata({
        isMac: true,
        isWindows: false,
        isWebClient: false,
        repos: [],
        showLocalNotifications: isLocalNotificationsPaneVisible({
          isWebClient: false,
          pickedHost: localHost,
          defaultHost: remoteHost
        })
      }).find((section) => section.id === 'notifications')?.searchEntries ?? []

    expect(matchesSettingsSearch('hidden workspaces', localNotificationsEntries)).toBe(true)
  })
})
