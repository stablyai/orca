import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { appStoreActions } from '@/store/actions'
import { useCallback, useEffect, useState } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import type { EmulatorHostPreferences } from '../../../../../../shared/emulator/emulator-host-preferences'
import { cn } from '@/lib/class-names'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { Badge } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import { Label } from '../../../ui/label'
import { AndroidGraphicsSetting } from './AndroidGraphicsSetting'
import { EmulatorOpeningSettings } from './EmulatorOpeningSettings'
import { MobileEmulatorAgentControlRow } from './MobileEmulatorAgentControlRow'
import { MobileEmulatorAvailabilityDetails } from './MobileEmulatorAvailabilityDetails'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import {
  getMobileEmulatorSearchEntries,
  MOBILE_EMULATOR_SETTING_ANCHORS
} from './mobile-emulator-search'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { emulatorErrorText, emulatorMessageText } from '@/lib/simulator/launch/emulator-error-copy'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { LOCAL_SETTINGS_HOST_SCOPE } from '../../host-scope/settings-host-scope'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'

type SimulatorDeviceRow = {
  name: string
  udid: string
  state: string
  runtime?: string
  isAvailable?: boolean
}

type CodedMessage = { message?: string; messageCode?: unknown; messageParams?: unknown }

type EmulatorAvailability = CodedMessage & {
  platform: string
  available: boolean
  devices: SimulatorDeviceRow[]
  simctl: { ok: boolean } & CodedMessage
  serveSim: { ok: boolean } & CodedMessage
  android: { sdkFound: boolean; sdkPath?: string } & CodedMessage
}

type MobileEmulatorSettingsPaneProps = {
  target?: RuntimeClientTarget
  settings: EmulatorHostPreferences
  updateSettings: (updates: Partial<EmulatorHostPreferences>) => Promise<void>
}

function statusText(
  availability: EmulatorAvailability | null,
  enabled: boolean,
  t: Translate = translate
): string {
  if (!enabled) {
    return t('auto.components.settings.MobileEmulatorSettingsPane.a4f1c82d90', 'Disabled')
  }
  if (!availability) {
    return t('auto.components.settings.MobileEmulatorSettingsPane.b5e2d93e01', 'Checking...')
  }
  return availability.available
    ? t('auto.components.settings.MobileEmulatorSettingsPane.c6f3ea4f12', 'Ready')
    : t('auto.components.settings.MobileEmulatorSettingsPane.d704fb5023', 'Needs setup')
}

function statusBadgeClassName(availability: EmulatorAvailability | null, enabled: boolean): string {
  if (!enabled) {
    return 'border-border/50 bg-muted/30 text-muted-foreground'
  }
  if (!availability) {
    return 'border-border/50 bg-muted/30 text-muted-foreground'
  }
  return availability.available
    ? 'border-status-success-border bg-status-success-background text-status-success'
    : 'border-destructive/30 bg-destructive/10 text-destructive'
}

function availabilityDetail(
  availability: EmulatorAvailability | null,
  enabled: boolean,
  t: Translate = translate
): string {
  if (!enabled) {
    return emulatorMessageText({ messageCode: 'disabled' })
  }
  if (!availability) {
    return t(
      'auto.components.settings.MobileEmulatorSettingsPane.06b06429c6',
      'Checking Android SDK and iOS Simulator support.'
    )
  }
  if (availability.available) {
    return availability.devices.length === 1
      ? t(
          'auto.components.settings.MobileEmulatorSettingsPane.6d1483d4a0',
          '1 emulator device detected.'
        )
      : t(
          'auto.components.settings.MobileEmulatorSettingsPane.0a452d4d3b',
          '{{value0}} emulator devices detected.',
          { value0: availability.devices.length }
        )
  }
  const source = [availability.simctl, availability.serveSim].find((check) => check.message)
  return emulatorMessageText(source ?? availability)
}

export function MobileEmulatorSettingsPane({
  settings,
  target = LOCAL_SETTINGS_HOST_SCOPE.target,
  updateSettings
}: MobileEmulatorSettingsPaneProps): React.JSX.Element {
  const t = useTranslate()
  useUiLanguageRevision()
  const [availability, setAvailability] = useState<EmulatorAvailability | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const enabled = settings.mobileEmulatorEnabled !== false

  const refreshAvailability = useCallback(async (): Promise<void> => {
    setRefreshing(true)
    try {
      const result = await callRuntimeRpc<EmulatorAvailability>(target, 'emulator.availability', {})
      setAvailability(result)
    } catch (error) {
      setAvailability({
        platform: '',
        available: false,
        devices: [],
        simctl: { ok: false },
        serveSim: { ok: false },
        android: { sdkFound: false, message: '' },
        message: emulatorErrorText(
          error,
          translate(
            'emulator.settings.availabilityCheckFailed',
            'Could not check emulator availability.'
          )
        )
      })
    } finally {
      setRefreshing(false)
    }
  }, [target])

  // Probing runs adb, which can start the adb server, so check only while enabled.
  useEffect(() => {
    if (enabled) {
      void refreshAvailability()
    }
  }, [enabled, refreshAvailability])

  const devices = availability?.devices ?? []
  return (
    <div className="space-y-10">
      <Button
        variant="outline"
        size="sm"
        onClick={() =>
          appStoreActions.openSettingsTarget({
            pane: 'servers',
            repoId: null,
            sectionId: 'emulator-sharing'
          })
        }
      >
        {t('emulator.host.manage', 'Manage device sharing on this host')}
      </Button>
      <SettingsGroup>
        <SearchableSetting
          title={t(
            'auto.components.settings.MobileEmulatorSettingsPane.d2d8632e0d',
            'Mobile emulator'
          )}
          description={t(
            'auto.components.settings.MobileEmulatorSettingsPane.bc39d0f115',
            'Configure mobile emulator support for Orca and coding agents.'
          )}
          keywords={getMobileEmulatorSearchEntries().flatMap((entry) => entry.keywords ?? [])}
          className="divide-y divide-border"
        >
          <SettingsSwitchRow
            label={t(
              'auto.components.settings.MobileEmulatorSettingsPane.b1e5af97e9',
              'Enable mobile emulator'
            )}
            description={t(
              'auto.components.settings.MobileEmulatorSettingsPane.f9af91ea26',
              'Show New Mobile Emulator and let agents connect to the active emulator.'
            )}
            checked={enabled}
            onChange={() => updateSettings({ mobileEmulatorEnabled: !enabled })}
          />

          <div id={MOBILE_EMULATOR_SETTING_ANCHORS.availability} className="py-3">
            <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
              <div className="min-w-0 grow basis-44 space-y-0.5">
                <Label>
                  {t(
                    'auto.components.settings.MobileEmulatorSettingsPane.ae1612c58c',
                    'Availability'
                  )}
                </Label>
                <p className="text-xs text-muted-foreground">
                  {availabilityDetail(availability, enabled, t)}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Badge
                  variant="outline"
                  className={cn('text-[11px]', statusBadgeClassName(availability, enabled))}
                >
                  {statusText(availability, enabled, t)}
                </Badge>
                <Button
                  type="button"
                  variant="outline"
                  size="icon-xs"
                  aria-label={t(
                    'auto.components.settings.MobileEmulatorSettingsPane.8aec2f99a0',
                    'Refresh emulator availability'
                  )}
                  onClick={() => void refreshAvailability()}
                  disabled={refreshing || !enabled}
                >
                  {refreshing ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="size-3.5" />
                  )}
                </Button>
              </div>
            </div>

            {enabled ? (
              <MobileEmulatorAvailabilityDetails
                local={target.kind === 'local'}
                availability={availability}
                configuredPath={settings.androidSdkPath ?? null}
                onSetAndroidSdkPath={async (path) => {
                  // Rejects so the Locate/Clear toast reports a failed save instead of passing silently.
                  await updateSettings({ androidSdkPath: path })
                  await refreshAvailability()
                }}
              />
            ) : null}
          </div>

          <EmulatorOpeningSettings
            settings={settings}
            devices={devices}
            enabled={enabled}
            updateSettings={updateSettings}
          />

          <AndroidGraphicsSetting
            settings={settings}
            enabled={enabled}
            updateSettings={updateSettings}
          />

          <div id={MOBILE_EMULATOR_SETTING_ANCHORS.androidClipboard}>
            <SettingsSwitchRow
              label={t('emulator.clipboard.label', 'Copy from Android to this computer')}
              description={t(
                'emulator.clipboard.description',
                'Sync copied Android text to this computer for newly opened devices. Android shows a notice for each copy.'
              )}
              checked={settings.mobileEmulatorAndroidClipboardSync !== false}
              disabled={!enabled}
              onChange={(checked) =>
                void updateSettings({ mobileEmulatorAndroidClipboardSync: checked })
              }
            />
          </div>

          {target.kind === 'local' &&
          getShortcutPlatform() === 'darwin' &&
          !isWebClientLocation() ? (
            <div id={MOBILE_EMULATOR_SETTING_ANCHORS.iosClipboard}>
              <SettingsSwitchRow
                label={t('emulator.iosClipboard.label', 'Copy from iOS Simulator to this computer')}
                description={t(
                  'emulator.iosClipboard.description',
                  'Sync copied simulator text to this computer for newly opened simulators.'
                )}
                checked={settings.mobileEmulatorIosClipboardSync === true}
                disabled={!enabled}
                onChange={(checked) =>
                  void updateSettings({ mobileEmulatorIosClipboardSync: checked })
                }
              />
            </div>
          ) : null}
        </SearchableSetting>
      </SettingsGroup>

      {enabled ? (
        <SearchableSetting
          id={MOBILE_EMULATOR_SETTING_ANCHORS.agentControl}
          title={t(
            'auto.components.settings.MobileEmulatorSettingsPane.fd698d2d47',
            'Agent mobile emulator control'
          )}
          description={t(
            'auto.components.settings.MobileEmulatorSettingsPane.19d39113b6',
            'Let coding agents control the active mobile emulator with Orca CLI commands.'
          )}
          keywords={getMobileEmulatorSearchEntries()[3]?.keywords}
        >
          <MobileEmulatorAgentControlRow
            hostId={
              target.kind === 'local' ? 'local' : toRuntimeExecutionHostId(target.environmentId)
            }
          />
        </SearchableSetting>
      ) : null}
    </div>
  )
}
