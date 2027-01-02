import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { GlobalWindowsRuntimeDefault } from '#shared/execution-host/project-runtime-preference'
import { normalizeGlobalWindowsRuntimeDefault } from '#shared/execution-host/project-runtime-preference'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/select'
import { SettingsRow, SettingsSegmentedControl } from '../../form-controls/SettingsFormControls'
import { useState } from 'react'
import {
  defaultLeavesWslForGood,
  defaultRuntimeOffersWsl,
  wslRuntimeLeaveCopy,
  wslRuntimeRetiredHint
} from './wsl-runtime-retired-choices'
import { useWslRuntimeRetired } from './use-wsl-runtime-retired'
import { RuntimeChangeConfirm } from './RuntimeChangeConfirm'
import { useWslHostsSettingOn } from '@/runtime/hosts/wsl/use-wsl-hosts-enabled'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'

type DefaultRuntimeSegment = GlobalWindowsRuntimeDefault['kind']

type DefaultWindowsProjectRuntimeSettingProps = {
  settings: Pick<GlobalSettings, 'localWindowsRuntimeDefault'>
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<unknown>
  wslSupportedPlatform: boolean
  wslAvailable: boolean
  wslDistros: string[]
  wslCapabilitiesLoading: boolean
}

const NO_DISTRO_VALUE = '__select_wsl_distro__'

export function DefaultWindowsProjectRuntimeSetting({
  settings,
  updateSettings,
  wslSupportedPlatform,
  wslAvailable,
  wslDistros,
  wslCapabilitiesLoading
}: DefaultWindowsProjectRuntimeSettingProps): React.JSX.Element | null {
  const t = useTranslate()
  const retired = useWslRuntimeRetired()
  const hostsOn = useWslHostsSettingOn()
  const [confirmingLeave, setConfirmingLeave] = useState(false)
  if (!wslSupportedPlatform) {
    return null
  }

  const defaultRuntime = normalizeGlobalWindowsRuntimeDefault(settings.localWindowsRuntimeDefault)
  // Why: WSL runtimes are retired for new choices; a saved WSL default keeps showing.
  const offersWsl = defaultRuntimeOffersWsl(defaultRuntime, retired)
  const nextWslDistro = getNextDefaultWslDistro(defaultRuntime, wslDistros)
  const distroOptions = getVisibleDistroOptions(defaultRuntime, wslDistros)
  const handleRuntimeChange = (value: DefaultRuntimeSegment): void => {
    if (value === 'windows-host') {
      if (defaultLeavesWslForGood(defaultRuntime, value, retired)) {
        setConfirmingLeave(true)
        return
      }
      void updateSettings({ localWindowsRuntimeDefault: { kind: 'windows-host' } })
      return
    }
    if (nextWslDistro) {
      void updateSettings({
        localWindowsRuntimeDefault: { kind: 'wsl', distro: nextWslDistro }
      })
    }
  }

  return (
    <section className="space-y-3">
      <SettingsRow
        label={t(
          'auto.components.settings.DefaultWindowsProjectRuntimeSetting.defaultRuntime',
          'Default project runtime'
        )}
        alignTop
        setting="localWindowsRuntimeDefault"
        description={getDefaultRuntimeDescription(
          defaultRuntime,
          wslAvailable,
          wslCapabilitiesLoading,
          retired,
          hostsOn,
          t
        )}
        control={
          <div className="flex w-52 flex-col items-stretch gap-2">
            <SettingsSegmentedControl<DefaultRuntimeSegment>
              ariaLabel={t(
                'auto.components.settings.DefaultWindowsProjectRuntimeSetting.defaultRuntime',
                'Default project runtime'
              )}
              value={defaultRuntime.kind}
              onChange={handleRuntimeChange}
              equalWidth
              options={[
                {
                  value: 'windows-host' as const,
                  label: t(
                    'auto.components.settings.DefaultWindowsProjectRuntimeSetting.windows',
                    'Windows'
                  )
                },
                {
                  value: 'wsl' as const,
                  label: t(
                    'auto.components.settings.DefaultWindowsProjectRuntimeSetting.wsl',
                    'WSL'
                  ),
                  disabled: wslCapabilitiesLoading || !wslAvailable || !nextWslDistro
                }
              ].filter((option) => option.value !== 'wsl' || offersWsl)}
            />
            {defaultRuntime.kind === 'wsl' ? (
              <Select
                value={defaultRuntime.distro ?? NO_DISTRO_VALUE}
                onValueChange={(distro) => {
                  if (distro !== NO_DISTRO_VALUE) {
                    void updateSettings({
                      localWindowsRuntimeDefault: { kind: 'wsl', distro }
                    })
                  }
                }}
                disabled={wslCapabilitiesLoading || !wslAvailable}
              >
                <SelectTrigger
                  size="sm"
                  aria-label={t('auto.components.RunTargetCombobox.wslDistro', 'WSL distro')}
                  className="w-full min-w-52"
                >
                  <SelectValue
                    placeholder={t(
                      'auto.components.settings.DefaultWindowsProjectRuntimeSetting.selectDistro',
                      'Select distro'
                    )}
                  />
                </SelectTrigger>
                <SelectContent>
                  {!defaultRuntime.distro ? (
                    <SelectItem value={NO_DISTRO_VALUE}>
                      {t(
                        'auto.components.settings.DefaultWindowsProjectRuntimeSetting.selectDistro',
                        'Select distro'
                      )}
                    </SelectItem>
                  ) : null}
                  {distroOptions.map((distro) => (
                    <SelectItem key={distro} value={distro}>
                      {distro}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}
          </div>
        }
      />
      {confirmingLeave ? (
        <RuntimeChangeConfirm
          message={wslRuntimeLeaveCopy('default', t, hostsOn)}
          onApply={() => {
            setConfirmingLeave(false)
            void updateSettings({ localWindowsRuntimeDefault: { kind: 'windows-host' } })
          }}
          onCancel={() => setConfirmingLeave(false)}
        />
      ) : null}
    </section>
  )
}

function getNextDefaultWslDistro(
  defaultRuntime: GlobalWindowsRuntimeDefault,
  wslDistros: readonly string[]
): string | null {
  if (defaultRuntime.kind === 'wsl' && defaultRuntime.distro?.trim()) {
    return defaultRuntime.distro.trim()
  }
  return wslDistros.find((distro) => distro.trim().length > 0) ?? null
}

function getVisibleDistroOptions(
  defaultRuntime: GlobalWindowsRuntimeDefault,
  wslDistros: readonly string[]
): string[] {
  const options = [...wslDistros]
  if (
    defaultRuntime.kind === 'wsl' &&
    defaultRuntime.distro &&
    !options.includes(defaultRuntime.distro)
  ) {
    return [defaultRuntime.distro, ...options]
  }
  return options
}

function getDefaultRuntimeDescription(
  defaultRuntime: GlobalWindowsRuntimeDefault,
  wslAvailable: boolean,
  wslCapabilitiesLoading: boolean,
  retired: boolean,
  hostsOn: boolean,
  t: Translate = translate
): string {
  if (defaultRuntime.kind === 'windows-host') {
    const windows = t(
      'auto.components.settings.DefaultWindowsProjectRuntimeSetting.windowsDescription',
      'Projects inherit Windows unless a project overrides it.'
    )
    return retired ? `${windows} ${wslRuntimeRetiredHint(t, hostsOn)}` : windows
  }
  if (!wslAvailable && !wslCapabilitiesLoading) {
    return t(
      'auto.components.settings.DefaultWindowsProjectRuntimeSetting.wslUnavailable',
      'WSL is not available. Projects that inherit WSL will need repair.'
    )
  }
  if (!defaultRuntime.distro) {
    return t(
      'auto.components.settings.DefaultWindowsProjectRuntimeSetting.distroRequired',
      'Choose a WSL distro before projects can inherit WSL.'
    )
  }
  return t(
    'auto.components.settings.DefaultWindowsProjectRuntimeSetting.wslDescription',
    'Projects inherit {{value0}} via WSL unless a project overrides it.',
    { value0: defaultRuntime.distro }
  )
}
