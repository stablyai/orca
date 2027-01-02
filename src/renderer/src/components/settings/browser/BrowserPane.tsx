import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { recomputeOn } from '@/lib/recompute-on'
import {
  relayedWslHostsSnapshot,
  subscribeRelayedWslHosts
} from '#shared/remote-runtime/relay/relayed-wsl-hosts'
import { useUserManagedRepos } from '@/store/repos/user-managed-repos'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStore } from '../../../store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { matchesSettingsSearch } from '../search/settings-search'
import { getCachedBrowserPaneSearchEntries } from './browser-pane-search'
import { getBrowserLinkRoutingDescription } from './routing/browser-link-routing-copy'
import { getBrowserUsePaneSearchEntries } from './use/browser-use-search'
import { BrowserHomePageSetting } from './BrowserHomePageSetting'
import { BrowserDefaultZoomSetting } from './BrowserDefaultZoomSetting'
import { BrowserMemorySaverSetting } from './BrowserMemorySaverSetting'
import { getBrowserMemorySaverSearchEntry } from './browser-memory-saver-search'
import { BrowserImportHostReady } from '@/components/browser-pane/import/use-browser-import-sources'
import { BrowserUseSetup } from './use/BrowserUsePane'
import { BrowserSearchEngineSetting } from './BrowserSearchEngineSetting'
import { BrowserLinkRoutingGroup } from './routing/BrowserLinkRoutingGroup'
import { BrowserTerminalLinkActionsSetting } from './routing/BrowserTerminalLinkActionsSetting'
import { BrowserLocalhostWorktreeLabelsSetting } from './routing/BrowserLocalhostWorktreeLabelsSetting'
import { BrowserClientHostedRemoteSetting } from './routing/BrowserClientHostedRemoteSetting'
import { BrowserSshWorkspaceRoutingSetting } from './routing/BrowserSshWorkspaceRoutingSetting'
import { BrowserProfileScopeSetting } from './profiles/BrowserProfileScopeSetting'
import { BrowserUserAgentSetting } from './BrowserUserAgentSetting'
import { BrowserSitePermissionsSetting } from './BrowserSitePermissionsSetting'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { BrowserSessionCookiesSection } from './profiles/BrowserSessionCookiesSection'
import { cancelBrowserSessionCookieScrollFrames } from './profiles/browser-session-cookie-scroll-frames'
import { BrowserNewProfileDialog } from './profiles/BrowserNewProfileDialog'
import { BrowserExtensionsSection } from './extensions/BrowserExtensionsSection'
import { getBrowserExtensionsSearchEntry } from './extensions/browser-extensions-search'
import { BrowserPasswordsSection } from './passwords/BrowserPasswordsSection'
import { getBrowserPasswordsSearchEntry } from './passwords/browser-passwords-copy'
import {
  createBrowserHomePageDraftState,
  resolveBrowserHomePageDraftState
} from './browser-home-page-draft-state'
import { buildSidebarHostOptions } from '../../sidebar/worktree-list/controls/sidebar-host-options'
import { getHostDisplayLabelOverrides } from '#shared/execution-host/host-setting-overrides'
import {
  getSettingsFocusedExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { isMacUserAgent } from '@/app-shell/platform/user-agent-platform'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useTranslate } from '@/i18n/use-translate'
import { translateBrowserSessionProfileLabel } from '@/lib/browser/profiles/browser-session-profile-label'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import {
  browserSessionHostOption,
  resolveAvailableBrowserSessionHostId
} from './profiles/browser-session-host-selection'
import { getDefaultBrowserProfileForHost } from '@/store/slices/browser/hosts/browser-host-state'
import { motionSafeScrollBehavior } from '@/hooks/theme/usePrefersReducedMotion'
import { appStoreActions } from '@/store/actions'

type BrowserPaneProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  onOpenComputerUse?: () => void
}

export function BrowserPane({
  settings,
  updateSettings,
  onOpenComputerUse
}: BrowserPaneProps): React.JSX.Element {
  const t = useTranslate()
  const languageRevision = useUiLanguageRevision()
  const searchQuery = useAppStoreKey('settingsSearchQuery')
  const browserDefaultUrl = useAppStoreKey('browserDefaultUrl')
  const browserDefaultSearchEngine = useAppStoreKey('browserDefaultSearchEngine')
  const browserDefaultZoomLevel = useAppStoreKey('browserDefaultZoomLevel')
  const browserSessionProfiles = useAppStoreKey('browserSessionProfiles')
  const repos = useUserManagedRepos()
  const sshTargetLabels = useAppStoreKey('sshTargetLabels')
  const sshConnectionStates = useAppStoreKey('sshConnectionStates')
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const runtimeStatusByEnvironmentId = useRuntimeStatusByEnvironmentId()
  const browserSessionHostIdOverride = useAppStoreKey('browserSessionHostIdOverride')
  const setBrowserSessionHostId = appStoreActions.setBrowserSessionHostId
  const detectedBrowsers = useAppStoreKey('detectedBrowsers')
  const browserSessionImportState = useAppStoreKey('browserSessionImportState')
  const setDefaultBrowserSessionProfileId = appStoreActions.setDefaultBrowserSessionProfileId
  const defaultProfile = browserSessionProfiles.find((p) => p.id === 'default')
  const nonDefaultProfiles = browserSessionProfiles.filter((p) => p.scope !== 'default')
  const persistedHomePageDraft = browserDefaultUrl ?? ''
  const [homePageDraftState, setHomePageDraftState] = useState(() =>
    createBrowserHomePageDraftState(persistedHomePageDraft)
  )
  const [newProfileHost, setNewProfileHost] = useState<ExecutionHostId | null>(null)
  const sessionCookieScrollFrameIdsRef = useRef<number[]>([])
  const resolvedHomePageDraftState = resolveBrowserHomePageDraftState(
    homePageDraftState,
    persistedHomePageDraft
  )

  if (resolvedHomePageDraftState !== homePageDraftState) {
    setHomePageDraftState(resolvedHomePageDraftState)
  }
  const homePageDraft = resolvedHomePageDraftState.value
  const setHomePageDraft = (value: string): void => {
    setHomePageDraftState((current) => ({ ...current, value }))
  }

  const setBrowserPaneRootNode = useCallback((node: HTMLDivElement | null) => {
    if (node !== null) {
      return
    }
    cancelBrowserSessionCookieScrollFrames(sessionCookieScrollFrameIdsRef)
  }, [])

  const selectedSearchEngine = browserDefaultSearchEngine ?? 'google'

  const browserSearchEntries = getCachedBrowserPaneSearchEntries()
  const showHomePage = matchesSettingsSearch(searchQuery, [browserSearchEntries[0]])
  const showSearchEngine = matchesSettingsSearch(searchQuery, [browserSearchEntries[1]])
  const showDefaultZoom = matchesSettingsSearch(searchQuery, [browserSearchEntries[2]])
  const showLinkRouting = matchesSettingsSearch(searchQuery, [browserSearchEntries[3]])
  const showLinkRoutingModifier = matchesSettingsSearch(searchQuery, [browserSearchEntries[4]])
  const showTerminalLinkActions = matchesSettingsSearch(searchQuery, [browserSearchEntries[5]])
  const showLocalhostLabels = matchesSettingsSearch(searchQuery, [browserSearchEntries[6]])
  const showCookies = matchesSettingsSearch(searchQuery, [browserSearchEntries[7]])
  const showClientHostedRemote = matchesSettingsSearch(searchQuery, [browserSearchEntries[8]])
  const showSshWorkspaceRouting = matchesSettingsSearch(searchQuery, [browserSearchEntries[9]])
  const showUserAgent = matchesSettingsSearch(searchQuery, [browserSearchEntries[10]])
  const showSitePermissions = matchesSettingsSearch(searchQuery, [browserSearchEntries[11]])
  const showProfileScope = matchesSettingsSearch(searchQuery, [browserSearchEntries[12]])
  const showLinkRoutingBackground = matchesSettingsSearch(searchQuery, [browserSearchEntries[13]])
  const showLinkPlacement = matchesSettingsSearch(searchQuery, [browserSearchEntries[14]])
  const showPasswords = matchesSettingsSearch(searchQuery, [getBrowserPasswordsSearchEntry(t)])
  // Browser tabs run in this desktop app; the web client has none to free.
  const showMemorySaver =
    !isWebClientLocation() &&
    matchesSettingsSearch(searchQuery, [getBrowserMemorySaverSearchEntry()])
  const showBrowserUse = matchesSettingsSearch(searchQuery, getBrowserUsePaneSearchEntries())
  const isMac = isMacUserAgent()
  const linkRoutingDescription = getBrowserLinkRoutingDescription(
    { isMac },
    settings.openLinksInAppModifierInverts === true,
    t
  )
  const hostLabelOverrides = useMemo(() => getHostDisplayLabelOverrides(settings), [settings])
  const relayedWslHosts = useSyncExternalStore(
    subscribeRelayedWslHosts,
    relayedWslHostsSnapshot,
    relayedWslHostsSnapshot
  )
  const browserSessionHostOptions = useMemo(
    () =>
      recomputeOn([relayedWslHosts, languageRevision], () =>
        buildSidebarHostOptions(
          {
            repos,
            sshTargetLabels,
            sshConnectionStates,
            settings,
            runtimeEnvironments,
            runtimeStatusByEnvironmentId,
            hostLabelOverrides
          },
          t
        ).map((host) => browserSessionHostOption(host, t))
      ),
    [
      repos,
      sshTargetLabels,
      sshConnectionStates,
      settings,
      runtimeEnvironments,
      runtimeStatusByEnvironmentId,
      hostLabelOverrides,
      relayedWslHosts,
      languageRevision,
      t
    ]
  )
  const settingsFocusedHostId = getSettingsFocusedExecutionHostId(settings)
  const selectedBrowserSessionHostId = resolveAvailableBrowserSessionHostId(
    browserSessionHostOptions,
    browserSessionHostIdOverride,
    settingsFocusedHostId
  )
  const activeBrowserSessionProfileId =
    useAppStore((s) => getDefaultBrowserProfileForHost(s, selectedBrowserSessionHostId)) ??
    'default'
  const activeBrowserSessionProfileLabel = translateBrowserSessionProfileLabel(
    browserSessionProfiles.find((profile) => profile.id === activeBrowserSessionProfileId)?.label,
    activeBrowserSessionProfileId,
    t
  )
  const hostReady =
    selectedBrowserSessionHostId === (browserSessionHostIdOverride ?? settingsFocusedHostId)
  useEffect(() => {
    if (!hostReady) {
      void setBrowserSessionHostId(selectedBrowserSessionHostId)
    }
  }, [hostReady, selectedBrowserSessionHostId, setBrowserSessionHostId])
  const selectBrowserSessionHost = useCallback(
    (hostId: ExecutionHostId) => {
      void setBrowserSessionHostId(hostId)
    },
    [setBrowserSessionHostId]
  )

  // One import dialog for the page, opened beside the profile it fills.
  const [cookieImport, setCookieImport] = useState({ profileId: 'default', open: false })
  const openCookieImport = (profileId: string): void => setCookieImport({ profileId, open: true })

  const requestSessionCookieScrollFrame = (callback: FrameRequestCallback): void => {
    let completed = false
    let frameId: number | undefined
    frameId = requestAnimationFrame((timestamp) => {
      completed = true
      if (frameId !== undefined) {
        sessionCookieScrollFrameIdsRef.current = sessionCookieScrollFrameIdsRef.current.filter(
          (pendingFrameId) => pendingFrameId !== frameId
        )
      }
      callback(timestamp)
    })
    if (!completed) {
      sessionCookieScrollFrameIdsRef.current.push(frameId)
    }
  }

  const showSessionCookies = (profileId: string | null, openImport: boolean): void => {
    cancelBrowserSessionCookieScrollFrames(sessionCookieScrollFrameIdsRef)
    useAppStore.getState().setSettingsSearchQuery('')
    requestSessionCookieScrollFrame(() => {
      requestSessionCookieScrollFrame(() => {
        const el = document.getElementById('browser-session-cookies')
        if (!el) {
          return
        }
        el.scrollIntoView({ behavior: motionSafeScrollBehavior(), block: 'start' })
        if (profileId === null) {
          return
        }
        // Many profiles scroll in a list of their own, which the page's scroll does not reach.
        const row = el.querySelector<HTMLElement>(
          `[data-browser-profile-id="${CSS.escape(profileId)}"]`
        )
        if (row?.parentElement) {
          row.parentElement.scrollTop = row.offsetTop - row.parentElement.offsetTop
        }
        if (openImport) {
          openCookieImport(profileId)
        }
      })
    })
  }

  const showPasswordsSection =
    showPasswords &&
    !isWebClientLocation() &&
    selectedBrowserSessionHostId === LOCAL_EXECUTION_HOST_ID
  const showExtensions =
    matchesSettingsSearch(searchQuery, [getBrowserExtensionsSearchEntry()]) &&
    selectedBrowserSessionHostId === LOCAL_EXECUTION_HOST_ID

  const pane = (
    <div ref={setBrowserPaneRootNode} className="space-y-10">
      {showBrowserUse ? (
        <SettingsGroup>
          <BrowserUseSetup
            hostId={selectedBrowserSessionHostId}
            onShowProfile={showSessionCookies}
            onOpenComputerUse={onOpenComputerUse}
          />
        </SettingsGroup>
      ) : null}

      {showHomePage ||
      showSearchEngine ||
      showDefaultZoom ||
      showMemorySaver ||
      showUserAgent ||
      showSitePermissions ||
      showLinkRouting ||
      showLinkRoutingModifier ||
      showLinkRoutingBackground ||
      showLinkPlacement ? (
        <SettingsGroup>
          {showHomePage ? (
            <BrowserHomePageSetting
              value={homePageDraft}
              onChange={setHomePageDraft}
              onSave={(url) => {
                appStoreActions.setBrowserDefaultUrl(url)
                setHomePageDraftState(createBrowserHomePageDraftState(url ?? ''))
              }}
            />
          ) : null}

          {showSearchEngine ? (
            <BrowserSearchEngineSetting
              selectedSearchEngine={selectedSearchEngine}
              onSearchEngineChange={(engine) => {
                appStoreActions.setBrowserDefaultSearchEngine(engine === 'google' ? null : engine)
              }}
            />
          ) : null}

          {showDefaultZoom ? (
            <BrowserDefaultZoomSetting
              value={browserDefaultZoomLevel}
              onChange={appStoreActions.setBrowserDefaultZoomLevel}
            />
          ) : null}

          {showMemorySaver ? (
            <BrowserMemorySaverSetting settings={settings} updateSettings={updateSettings} />
          ) : null}

          {showUserAgent ? <BrowserUserAgentSetting /> : null}

          {showSitePermissions ? <BrowserSitePermissionsSetting /> : null}

          <BrowserLinkRoutingGroup
            settings={settings}
            linkRoutingDescription={linkRoutingDescription}
            isMac={isMac}
            updateSettings={updateSettings}
            showLinkRouting={showLinkRouting}
            showModifier={showLinkRoutingModifier}
            showBackground={showLinkRoutingBackground}
            showPlacement={showLinkPlacement}
          />
        </SettingsGroup>
      ) : null}

      {showTerminalLinkActions ? (
        <BrowserTerminalLinkActionsSetting
          settings={settings}
          isMac={isMac}
          updateSettings={updateSettings}
        />
      ) : null}

      {showLocalhostLabels || showProfileScope ? (
        <SettingsGroup>
          {showLocalhostLabels ? (
            <BrowserLocalhostWorktreeLabelsSetting
              settings={settings}
              updateSettings={updateSettings}
            />
          ) : null}

          {showProfileScope ? (
            <BrowserProfileScopeSetting settings={settings} updateSettings={updateSettings} />
          ) : null}
        </SettingsGroup>
      ) : null}

      {showClientHostedRemote || showSshWorkspaceRouting ? (
        <SettingsGroup
          title={t('settings.browser.remoteBrowsing.heading', 'Remote browsing')}
          description={t(
            'settings.browser.remoteBrowsing.headingDescription',
            'Choose where remote workspace pages render.'
          )}
        >
          {showClientHostedRemote ? (
            <BrowserClientHostedRemoteSetting settings={settings} updateSettings={updateSettings} />
          ) : null}

          {showSshWorkspaceRouting ? (
            <BrowserSshWorkspaceRoutingSetting
              settings={settings}
              updateSettings={updateSettings}
            />
          ) : null}
        </SettingsGroup>
      ) : null}

      {showCookies || showPasswordsSection || showExtensions ? (
        <SettingsGroup>
          {showCookies ? (
            <BrowserSessionCookiesSection
              defaultProfile={defaultProfile}
              nonDefaultProfiles={nonDefaultProfiles}
              detectedBrowsers={detectedBrowsers}
              importState={browserSessionImportState}
              cookieImport={cookieImport}
              onImport={openCookieImport}
              onImportClosed={() => setCookieImport((last) => ({ ...last, open: false }))}
              hostOptions={browserSessionHostOptions}
              selectedHostId={selectedBrowserSessionHostId}
              activeProfileId={activeBrowserSessionProfileId}
              onAddProfile={() => setNewProfileHost(selectedBrowserSessionHostId)}
              onSelectHost={selectBrowserSessionHost}
              onSelectDefaultProfile={() => setDefaultBrowserSessionProfileId(null)}
              onSelectProfile={setDefaultBrowserSessionProfileId}
              suggestSignInImport={settings.browserSuggestSignInImport !== false}
              onToggleSuggestSignInImport={() =>
                updateSettings({
                  browserSuggestSignInImport: settings.browserSuggestSignInImport === false
                })
              }
            />
          ) : null}

          {/* The vault lives on this computer only, so it follows the local host's profiles. */}
          {showPasswordsSection ? (
            <BrowserPasswordsSection
              browserProfileId={activeBrowserSessionProfileId}
              profileLabel={activeBrowserSessionProfileLabel}
              settings={settings}
              updateSettings={updateSettings}
            />
          ) : null}

          {/* Why local only: release 1 runs extensions in this computer's browser profiles. */}
          {showExtensions ? (
            <BrowserExtensionsSection
              profileId={activeBrowserSessionProfileId}
              profileLabel={activeBrowserSessionProfileLabel}
              settings={settings}
              updateSettings={updateSettings}
            />
          ) : null}
        </SettingsGroup>
      ) : null}

      <BrowserNewProfileDialog hostId={newProfileHost} onClose={() => setNewProfileHost(null)} />
    </div>
  )
  return <BrowserImportHostReady value={hostReady}>{pane}</BrowserImportHostReady>
}
