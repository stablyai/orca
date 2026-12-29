import type React from 'react'
import { AppWindow, Folder, GitFork } from 'lucide-react'
import { useEffect, useRef } from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useAppStore } from '../../../store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { CliSection } from '../cli/install/CliSection'
import { GeneralEditorSettingsSection } from '../editor/GeneralEditorSettingsSection'
import { GeneralAutoSaveSetting } from '../editor/GeneralAutoSaveSetting'
import { GeneralSupportStarAction } from './GeneralSupportSection'
import { GeneralUpdateSettingsSection } from '../updates/GeneralUpdateSettingsSection'
import {
  GeneralWorkspaceSettingsSection,
  useNestWorkspacesSetting
} from './GeneralWorkspaceSettingsSection'
import { useWorkspaceDirSetting } from './RemoteWorkspaceDirectorySetting'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { LOCAL_SETTINGS_HOST_SCOPE } from '@/runtime/hosts/selection/settings-host-scope'
import {
  getEqualizeTabGroupsSearchEntry,
  getGeneralCliSearchEntries,
  getGeneralNavigationSearchEntries,
  getGeneralPreviewTabsSearchEntry,
  getGeneralUpdatesCardSearchEntries
} from './general-search'
import { isUpdateDelaySettingVisible } from '../updates/updates-search'
import { getOrcaCloudTeamCapabilities } from '../../../../../shared/orca-profiles/orca-cloud-team-policy'
import { getDefaultWorktreeHostSearchEntry } from './default-worktree-host-search'
import { getGeneralEditorSearchDescriptors } from '../editor/general-editor-search'
import { getGeneralProjectRuntimeSearchEntries } from './project-runtime/general-project-runtime-search'
import { RecentTabOrderControl } from '../appearance/RecentTabOrderControl'
import { matchesSettingsSearch, type SettingsSearchEntry } from '../search/settings-search'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SettingsNavigationRow } from '../form-controls/SettingsNavigationRow'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'
import { useTranslate } from '@/i18n/use-translate'
import { DefaultWindowsProjectRuntimeSetting } from './project-runtime/DefaultWindowsProjectRuntimeSetting'
import {
  DefaultWorktreeHostSetting,
  selectHasDefaultWorktreeHostChoice
} from './DefaultWorktreeHostSetting'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { GeneralConfirmationsSection } from './GeneralConfirmationsSection'
import { GeneralSearchResults } from './GeneralSearchResults'
import { isSettingsFileActive } from '../../../../../shared/settings/settings-file/settings-file-types'
import { getSettingsFileSearchEntry } from './settings-file-search'
import { SettingsFileSetting } from './SettingsFileSetting'
import { getGeneralSubPageTitle, type GeneralSubPage } from './general-sub-pages'
import { useOpenInMenuDraft } from './OpenInMenuSetting'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { appStoreActions } from '@/store/actions'

export function getDesktopPlatformFromUserAgent(userAgent: string): 'darwin' | 'win32' | 'other' {
  if (userAgent.includes('Mac')) {
    return 'darwin'
  }
  if (userAgent.includes('Windows')) {
    return 'win32'
  }
  return 'other'
}

export function shouldShowProjectRuntimeSection(
  wslSupportedPlatform: boolean | undefined,
  searchQuery: string,
  entries: SettingsSearchEntry[]
): boolean {
  return Boolean(wslSupportedPlatform) && matchesSettingsSearch(searchQuery, entries)
}

export function getTabOrderControlSearchKeywords(
  entries = getGeneralNavigationSearchEntries()
): string[] {
  const entry = entries[0]
  return entry ? [entry.title, entry.description ?? '', ...(entry.keywords ?? [])] : []
}

const EMPTY_WSL_DISTROS: string[] = []

type GeneralPaneProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  fontSuggestions: string[]
  onRequestFontSuggestions?: () => void
  wslSupportedPlatform?: boolean
  wslAvailable?: boolean
  wslDistros?: string[]
  wslCapabilitiesLoading?: boolean
  subPage?: GeneralSubPage | null
  onSelectSubPage: (page: GeneralSubPage, sectionId?: string) => void
  /** Sections with their own page, listed last. */
  nestedSections: readonly { id: string; title: string; description?: string }[]
  onOpenSection: (id: string) => void
  /** The host whose workspace creates read Folder per project. */
  hostScope?: SettingsHostScope
}

export function GeneralPane(props: GeneralPaneProps): React.JSX.Element {
  const query = useAppStoreKey('settingsSearchQuery')
  const includeUpdateDelay = useAppStoreKey('orcaProfileAuthStatus', (orcaProfileAuthStatus) =>
    isUpdateDelaySettingVisible(
      props.settings,
      getOrcaCloudTeamCapabilities(orcaProfileAuthStatus)?.teamPolicy
    )
  )
  const includeRemoteServerUpdates = useAppStoreKey(
    'remoteServerUpdates',
    (remoteServerUpdates) => remoteServerUpdates.size > 0
  )
  const refreshRemoteUpdates = appStoreActions.refreshRemoteServerUpdates
  const remoteUpdatesRequested = useRef(false)
  const aboutMatches = matchesSettingsSearch(
    query,
    getGeneralUpdatesCardSearchEntries({
      includeUpdateDelay,
      includeRemoteServerUpdates
    })
  )
  const showAbout = !props.subPage && aboutMatches
  useEffect(() => {
    if (showAbout && !remoteUpdatesRequested.current) {
      remoteUpdatesRequested.current = true
      // Passive check: an options-less check keeps earlier failure details; the server list
      // reports its own check's failure.
      refreshRemoteUpdates().catch((error: unknown) =>
        console.warn('[remote-server-updates] passive check failed:', error)
      )
    }
  }, [showAbout, refreshRemoteUpdates])
  return (
    <GeneralPaneView
      key={props.subPage ?? 'root'}
      {...props}
      query={query}
      aboutMatches={aboutMatches}
    />
  )
}

function GeneralPaneView({
  subPage = null,
  query,
  aboutMatches,
  ...props
}: GeneralPaneProps & { query: string; aboutMatches: boolean }): React.JSX.Element {
  const t = useTranslate()
  // This owner survives search presentation changes, but ends when its selected page is left.
  const openInDraft = useOpenInMenuDraft(props.settings.openInApplications)
  if (query.trim() === '' && subPage) {
    return subPage === 'editor' ? (
      <GeneralEditorSettingsSection {...props} />
    ) : (
      <GeneralWorkspaceSettingsSection {...props} page={subPage} openInDraft={openInDraft} />
    )
  }
  const showNavigation = matchesSettingsSearch(query, {
    title: t('auto.components.settings.Settings.7807c11c4d', 'General')
  })
  return (
    <div className="space-y-10">
      <GeneralRootSettings
        {...props}
        query={query}
        showNavigation={showNavigation}
        aboutMatches={aboutMatches}
      />
      {query.trim() && !showNavigation ? (
        <GeneralSearchResults query={query} onSelect={props.onSelectSubPage} />
      ) : null}
    </div>
  )
}

function GeneralRootSettings({
  query,
  showNavigation,
  aboutMatches,
  settings,
  updateSettings,
  onSelectSubPage,
  nestedSections,
  onOpenSection,
  wslSupportedPlatform,
  wslAvailable,
  wslCapabilitiesLoading,
  wslDistros = EMPTY_WSL_DISTROS,
  hostScope = LOCAL_SETTINGS_HOST_SCOPE
}: GeneralPaneProps & {
  query: string
  showNavigation: boolean
  aboutMatches: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const nestWorkspaces = useNestWorkspacesSetting(hostScope, settings, updateSettings)
  const workspaceDir = useWorkspaceDirSetting(hostScope, settings, updateSettings)
  const tabsEntries = getGeneralNavigationSearchEntries()
  const runtimeEntries = getGeneralProjectRuntimeSearchEntries()
  const showRuntime = shouldShowProjectRuntimeSection(wslSupportedPlatform, query, runtimeEntries)
  const hasDefaultWorktreeHostChoice = useAppStore(selectHasDefaultWorktreeHostChoice)
  const showDefaultWorktreeHost =
    hasDefaultWorktreeHostChoice &&
    matchesSettingsSearch(query, [getDefaultWorktreeHostSearchEntry()])
  const autoSaveEntries = getGeneralEditorSearchDescriptors()
    .filter((descriptor) => descriptor.page === null)
    .map(({ entry }) => entry)
  const worktreeDefaults = useAppStoreKey(
    'worktreeVisibilityDefaultsByHost',
    (worktreeVisibilityDefaultsByHost) =>
      worktreeVisibilityDefaultsByHost[getRuntimeTargetHostId(hostScope.target)]
  )
  let visibilitySummary: string | undefined
  if (worktreeDefaults) {
    visibilitySummary =
      Object.keys(worktreeDefaults.sourcePreferences?.builtIn ?? {}).length ||
      Object.keys(worktreeDefaults.sourcePreferences?.custom ?? {}).length ||
      worktreeDefaults.customSources?.length
        ? t('settings.general.worktrees.customRules', 'Custom rules')
        : worktreeDefaults.external === 'show'
          ? t('settings.general.worktrees.shown', 'Shown by default')
          : t('settings.general.worktrees.hidden', 'All hidden')
  }
  return (
    <>
      {aboutMatches ? (
        <GeneralUpdateSettingsSection headerAction={<GeneralSupportStarAction />} />
      ) : null}
      {showNavigation || showRuntime || showDefaultWorktreeHost ? (
        <SettingsGroup title={t('settings.general.workspaces.title', 'Workspaces')}>
          {showNavigation ? (
            <>
              <SettingsNavigationRow
                icon={<Folder className="size-4" />}
                title={getGeneralSubPageTitle('folder', t)}
                path={
                  workspaceDir.setting.state === 'ready' ? workspaceDir.setting.value : undefined
                }
                value={
                  nestWorkspaces.setting.state !== 'ready'
                    ? undefined
                    : nestWorkspaces.setting.value
                      ? t('settings.general.folder.perProject', 'Folder per project')
                      : t('settings.general.folder.oneFolder', 'One folder')
                }
                onClick={() => onSelectSubPage('folder')}
              />
              <SettingsNavigationRow
                icon={<GitFork className="size-4" />}
                title={getGeneralSubPageTitle('worktrees', t)}
                description={t(
                  'settings.general.worktrees.description',
                  'Claude Code, GSD and other locations'
                )}
                value={visibilitySummary}
                onClick={() => onSelectSubPage('worktrees')}
              />
              <SettingsNavigationRow
                icon={<AppWindow className="size-4" />}
                title={getGeneralSubPageTitle('open-in', t)}
                description={t(
                  'settings.general.openIn.description',
                  'Apps in a workspace’s Open in menu'
                )}
                value={
                  settings.openInApplications?.map((application) => application.label).join(', ') ||
                  t('settings.general.openIn.none', 'No apps added')
                }
                onClick={() => onSelectSubPage('open-in')}
              />
            </>
          ) : null}
          {showDefaultWorktreeHost ? (
            <DefaultWorktreeHostSetting settings={settings} updateSettings={updateSettings} />
          ) : null}
          {showRuntime ? (
            <DefaultWindowsProjectRuntimeSetting
              settings={settings}
              updateSettings={updateSettings}
              wslSupportedPlatform={Boolean(wslSupportedPlatform)}
              wslAvailable={Boolean(wslAvailable)}
              wslDistros={wslDistros}
              wslCapabilitiesLoading={Boolean(wslCapabilitiesLoading)}
            />
          ) : null}
        </SettingsGroup>
      ) : null}
      {matchesSettingsSearch(query, tabsEntries) ? (
        <SettingsGroup title={t('settings.general.tabs.title', 'Tabs')}>
          <RecentTabOrderControl
            ctrlTabOrderMode={settings.ctrlTabOrderMode ?? 'mru'}
            keywords={getTabOrderControlSearchKeywords(tabsEntries)}
            updateSettings={updateSettings}
          />
          <SearchableSetting
            title={t('settings.general.previewTabs.title', 'Preview tabs')}
            description={t(
              'settings.general.previewTabs.description',
              'Single-click to reuse a preview tab until you edit or pin it.'
            )}
            keywords={getGeneralPreviewTabsSearchEntry().keywords}
          >
            <SettingsSwitchRow
              label={t('settings.general.previewTabs.title', 'Preview tabs')}
              description={t(
                'settings.general.previewTabs.description',
                'Single-click to reuse a preview tab until you edit or pin it.'
              )}
              checked={settings.editorPreviewTabsEnabled ?? true}
              onChange={() =>
                updateSettings({
                  editorPreviewTabsEnabled: !(settings.editorPreviewTabsEnabled ?? true)
                })
              }
            />
          </SearchableSetting>
          <EqualizeTabGroupsSetting
            hostScope={hostScope}
            settings={settings}
            updateSettings={updateSettings}
          />
        </SettingsGroup>
      ) : null}
      {showNavigation || matchesSettingsSearch(query, autoSaveEntries) ? (
        <SettingsGroup
          title={t('auto.components.settings.GeneralEditorSettingsSection.45c6e85c4d', 'Editor')}
        >
          <GeneralAutoSaveSetting settings={settings} updateSettings={updateSettings} />
          {showNavigation ? (
            <SettingsNavigationRow
              title={getGeneralSubPageTitle('editor', t)}
              description={t(
                'settings.general.editor.description',
                'Saving, editor, diff and Markdown options'
              )}
              value={
                settings.diffDefaultView === 'side-by-side'
                  ? t('settings.general.editor.sideBySide', 'Side-by-side diffs')
                  : t('settings.general.editor.inline', 'Inline diffs')
              }
              onClick={() => onSelectSubPage('editor')}
            />
          ) : null}
        </SettingsGroup>
      ) : null}
      <GeneralConfirmationsSection settings={settings} updateSettings={updateSettings} />
      {matchesSettingsSearch(query, getGeneralCliSearchEntries()) ? (
        <CliSection
          currentPlatform={getDesktopPlatformFromUserAgent(navigator.userAgent)}
          settings={settings}
          wslSupportedPlatform={wslSupportedPlatform}
          wslAvailable={wslAvailable}
          wslCapabilitiesLoading={wslCapabilitiesLoading}
        />
      ) : null}
      {showNavigation && nestedSections.length > 0 ? (
        <SettingsGroup>
          {nestedSections.map(({ id, title, description }) => (
            <SettingsNavigationRow
              key={id}
              title={title}
              description={description}
              onClick={() => onOpenSection(id)}
            />
          ))}
        </SettingsGroup>
      ) : null}
      {window.api.settings.getFileStatus &&
      isSettingsFileActive(settings.settingsFileState) &&
      matchesSettingsSearch(query, getSettingsFileSearchEntry()) ? (
        <SettingsFileSetting />
      ) : null}
    </>
  )
}

function EqualizeTabGroupsSetting({
  hostScope,
  settings,
  updateSettings
}: {
  hostScope: SettingsHostScope
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const entry = getEqualizeTabGroupsSearchEntry()
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const { setting, readOnly, update } = useHostSetting({
    owner: hostScope.target,
    available: hostScope.available,
    settingKey: 'autoEqualizeTabGroups',
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  })
  const description =
    setting.state === 'error'
      ? t('components.settings.hostScope.loadFailed', 'Could not load settings for this host.')
      : setting.state === 'unsupported' || readOnly
        ? getHostSettingUnsupportedNote(hostLabel, t)
        : entry.description
  return (
    <SearchableSetting id={entry.targetSectionId} {...entry}>
      <SettingsSwitchRow
        label={entry.title}
        description={description}
        checked={setting.state === 'ready' && setting.value}
        disabled={setting.state !== 'ready' || readOnly}
        onChange={(checked) => void update(checked)}
      />
    </SearchableSetting>
  )
}
