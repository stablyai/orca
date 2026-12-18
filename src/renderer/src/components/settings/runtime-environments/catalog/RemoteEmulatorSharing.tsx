import { useEffect, useState } from 'react'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AndroidProjectRule } from '../../../../../../shared/emulator/android-project-sharing'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { installWindowVisibilityTimeoutPoller } from '@/lib/window-activity/window-visibility-timeout-poller'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import { AndroidProjectDeviceSettings } from '../../mobile/emulator/AndroidProjectDeviceSettings'
import { AndroidDeviceAccessRequests } from '../../../emulator-pane/devices/AndroidDeviceAccessRequests'
import type { RawEmulatorDevice } from '../../../emulator-pane/devices/emulator-device-row-mapping'
import type { EmulatorHostPreferences } from '../../../../../../shared/emulator/emulator-host-preferences'

export function RemoteEmulatorSharing({
  settings,
  target,
  hostName,
  projects,
  updateSettings: update,
  setAudience
}: {
  settings: EmulatorHostPreferences
  target: RuntimeClientTarget
  hostName: string | null
  projects?: string[]
  updateSettings: (patch: Partial<EmulatorHostPreferences>) => Promise<void>
  setAudience: (device: string, rule: AndroidProjectRule | null) => Promise<void>
}) {
  const t = useTranslate()
  const workspace = useAppStoreKey('activeWorktreeId')
  const [devices, setDevices] = useState<RawEmulatorDevice[] | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    const stop = installWindowVisibilityTimeoutPoller({
      getDelayMs: () => 10000,
      run: async () => {
        try {
          const rows = await callRuntimeRpc<RawEmulatorDevice[]>(target, 'emulator.listDevices', {})
          if (active) {
            setDevices(rows)
            setError('')
          }
        } catch (cause) {
          if (active) {
            setDevices(null)
            setError(cause instanceof Error ? cause.message : String(cause))
          }
        }
      }
    })
    return () => {
      active = false
      stop()
    }
  }, [target])
  return (
    <SettingsGroup
      id="emulator-sharing"
      title={
        hostName
          ? t('emulator.host.sharing', 'Emulator sharing on {{host}}', { host: hostName })
          : t('emulator.project.settings', 'Emulator sharing')
      }
      bodyClassName="space-y-3"
    >
      <SettingsSwitchRow
        label={t('emulator.project.discovery', 'Automatically discover remote devices')}
        description={t(
          'emulator.project.discoveryDetail',
          'Look for devices offered by paired hosts when the device picker is open.'
        )}
        checked={settings.discoverPairedEmulators !== false}
        onChange={(value) => void update({ discoverPairedEmulators: value })}
      />
      <SettingsSwitchRow
        label={t('emulator.project.autoShare', 'Automatically share with matching Git projects')}
        description={t(
          'emulator.project.autoShareDetail',
          'Offer devices on this computer to paired desktops working on the same Git project. A device-specific choice overrides this default.'
        )}
        checked={settings.autoShareProjectEmulators !== false}
        onChange={(value) => void update({ autoShareProjectEmulators: value })}
      />
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      {devices === null && !error && (
        <p role="status">{t('emulator.host.loading', 'Loading device settings…')}</p>
      )}
      {devices && (
        <AndroidProjectDeviceSettings
          settings={settings}
          target={target}
          projectsOnHost={projects}
          setAudience={setAudience}
          devices={devices.map((d) => ({
            name: d.name,
            backend: d.backend,
            available: d.isAvailable,
            udid:
              d.backend === 'android' && (d.detail === 'avd' || d.detail === 'emulator')
                ? d.name
                : d.id
          }))}
        />
      )}
      {workspace && (
        <AndroidDeviceAccessRequests
          key={workspace}
          worktreeId={workspace}
          hostId={target.kind === 'environment' ? target.environmentId : undefined}
        />
      )}
    </SettingsGroup>
  )
}
