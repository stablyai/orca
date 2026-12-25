import { useState } from 'react'
import { Info, Loader2, RotateCw } from 'lucide-react'
import { isOrcaAccountSelfDeleteAvailable } from '../../../../../shared/orca-profiles/account-deletion'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useOrcaProfileAuthStatusRefresh } from '@/components/orca-profiles/use-orca-profile-auth-status-refresh'
import { useMountedRef } from '@/hooks/useMountedRef'
import { Button } from '../../ui/button'
import { Label } from '../../ui/label'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../../ui/tooltip'
import { AdvancedNetworkSettingsSection } from './network/AdvancedNetworkSettingsSection'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { Switch } from '@/components/ui/switch'
import { getAdvancedSearchEntry } from './advanced-search'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { matchesSettingsSearch } from '../search/settings-search'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  LOCAL_SETTINGS_HOST_SCOPE,
  type SettingsHostScope
} from '@/runtime/hosts/selection/settings-host-scope'
import { ThisComputerScopeLabel } from '../host-scope/setting-scope-label'
import { OrcaUninstallSection } from './uninstall/OrcaUninstallSection'
import { DeleteAccountSection } from './account-deletion/DeleteAccountSection'

type AdvancedPaneProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  hostScope?: SettingsHostScope
}

// Leaving the page unmounts it; the restart notice must survive that.
let http1CompatibilityAtFirstOpen: boolean | undefined

export function AdvancedPane({
  settings,
  updateSettings,
  hostScope = LOCAL_SETTINGS_HOST_SCOPE
}: AdvancedPaneProps): React.JSX.Element {
  const t = useTranslate()
  const searchQuery = useAppStoreKey('settingsSearchQuery')
  const authStatus = useAppStoreKey('orcaProfileAuthStatus')
  const showAccountDeletion = !isWebClientLocation() && isOrcaAccountSelfDeleteAvailable(authStatus)
  useOrcaProfileAuthStatusRefresh()
  const mountedRef = useMountedRef()
  const [http1CompatibilityRelaunching, setHttp1CompatibilityRelaunching] = useState(false)
  const http1CompatibilityEnabled = Boolean(settings.electronHttp1CompatibilityMode)
  const [http1CompatibilityInitial] = useState(() => {
    http1CompatibilityAtFirstOpen ??= http1CompatibilityEnabled
    return http1CompatibilityAtFirstOpen
  })
  const http1CompatibilityRestartRequired = http1CompatibilityEnabled !== http1CompatibilityInitial

  const toggleHttp1CompatibilityMode = (): void => {
    updateSettings({ electronHttp1CompatibilityMode: !http1CompatibilityEnabled })
  }

  const handleHttp1CompatibilityRelaunch = (): void => {
    setHttp1CompatibilityRelaunching(true)
    void window.api.app.relaunch().catch((error) => {
      console.error('[settings] failed to relaunch for HTTP/1.1 compatibility:', error)
      if (mountedRef.current) {
        setHttp1CompatibilityRelaunching(false)
      }
    })
  }

  return (
    <div className="space-y-10">
      <SettingsGroup
        title={t('auto.components.settings.AdvancedPane.8d8d8ac599', 'Compatibility')}
        description={t(
          'auto.components.settings.AdvancedPane.8b7a8df299',
          'Low-level workarounds for support troubleshooting.'
        )}
      >
        <SearchableSetting
          title={getAdvancedSearchEntry().http1Compatibility.title}
          description={getAdvancedSearchEntry().http1Compatibility.description}
          keywords={getAdvancedSearchEntry().http1Compatibility.keywords}
          className="space-y-2 py-2"
          id="advanced-http1-compatibility"
        >
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0 shrink">
              <div className="flex items-center gap-1.5">
                <Label id="advanced-http1-compatibility-label">
                  {t('auto.components.settings.AdvancedPane.e9506d3377', 'HTTP/1.1 Compatibility')}
                </Label>
                <ThisComputerScopeLabel />
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        aria-label={t(
                          'auto.components.settings.AdvancedPane.6627e75c92',
                          'Explain HTTP/1.1 compatibility'
                        )}
                        className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
                      >
                        <Info className="size-3.5" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent
                      side="top"
                      sideOffset={6}
                      className="max-w-[280px] leading-relaxed"
                    >
                      {t(
                        'auto.components.settings.AdvancedPane.b3ad629640',
                        'Use for HTTP/2 download errors on a VPN or proxy. Applies to all Electron traffic after restart.'
                      )}
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              </div>
            </div>
            <Switch
              checked={http1CompatibilityEnabled}
              onCheckedChange={toggleHttp1CompatibilityMode}
              aria-labelledby="advanced-http1-compatibility-label"
            />
          </div>

          {http1CompatibilityRestartRequired ? (
            <div className="flex items-center justify-between gap-3 rounded-md border border-border/50 bg-muted/30 px-3 py-2">
              <div className="min-w-0">
                <p className="text-xs font-medium">
                  {t('auto.components.settings.AdvancedPane.89958d7edf', 'Restart required')}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t(
                    'auto.components.settings.AdvancedPane.87a2cb2ac8',
                    'Orca applies this networking mode at startup.'
                  )}
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={handleHttp1CompatibilityRelaunch}
                disabled={http1CompatibilityRelaunching}
                className="shrink-0 gap-1.5"
              >
                {http1CompatibilityRelaunching ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <RotateCw className="size-3.5" />
                )}
                {t('auto.components.settings.AdvancedPane.40b29e0bf3', 'Restart')}
              </Button>
            </div>
          ) : null}
        </SearchableSetting>
      </SettingsGroup>

      <SettingsGroup
        title={t('auto.components.settings.AdvancedPane.network', 'Network')}
        description={t(
          'auto.components.settings.AdvancedPane.networkDescription',
          'App-level network routing for proxies and corporate environments.'
        )}
      >
        <AdvancedNetworkSettingsSection
          key={runtimeTargetEnvironmentId(hostScope.target) ?? 'local'}
          settings={settings}
          updateSettings={updateSettings}
          hostScope={hostScope}
        />
      </SettingsGroup>

      {/* Hidden, not unmounted, so filtering mid-run keeps the run's progress. */}
      <SettingsGroup
        id="advanced-uninstall"
        title={t('settings.uninstall.groupTitle', 'Uninstall')}
        className={
          matchesSettingsSearch(searchQuery, [getAdvancedSearchEntry().uninstall])
            ? undefined
            : 'hidden'
        }
      >
        <OrcaUninstallSection />
      </SettingsGroup>

      {showAccountDeletion ? (
        <SettingsGroup
          id="advanced-orca-account"
          title={t('settings.deleteAccount.groupTitle', 'Orca account')}
          className={
            matchesSettingsSearch(searchQuery, [getAdvancedSearchEntry().deleteAccount])
              ? undefined
              : 'hidden'
          }
        >
          <DeleteAccountSection />
        </SettingsGroup>
      ) : null}
    </div>
  )
}
