import type { GlobalSettings } from '#shared/settings/global-settings-types'

import {
  type GlobalWindowsRuntimeDefault,
  normalizeGlobalWindowsRuntimeDefault
} from '#shared/execution-host/project-runtime-preference'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/select'
import { SettingsRow, SettingsSegmentedControl } from '../../form-controls/SettingsFormControls'
import { useState } from 'react'
import {
  defaultLeavesWslForGood,
  defaultRuntimeOffersWsl,
  wslRuntimeLeaveCopy,
  wslRuntimeRetiredHint
} from '../../general/project-runtime/wsl-runtime-retired-choices'
import { useWslRuntimeRetired } from '../../general/project-runtime/use-wsl-runtime-retired'
import { RuntimeChangeConfirm } from '../../general/project-runtime/RuntimeChangeConfirm'
import { useWslHostsSettingOn } from '@/runtime/hosts/wsl/use-wsl-hosts-enabled'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'

type AgentRuntimeSegment = GlobalWindowsRuntimeDefault['kind']

type AgentRuntimeSettingProps = {
  settings: Pick<GlobalSettings, 'localWindowsRuntimeDefault'>
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<unknown>
  refresh: () => Promise<unknown>
  wslSupportedPlatform?: boolean
  wslAvailable?: boolean
  wslDistros?: string[]
  wslCapabilitiesLoading?: boolean
}

const EMPTY_WSL_DISTROS: string[] = []
const NO_DISTRO_VALUE = '__select_wsl_distro__'

function getHostRuntimeLabel(t: Translate = translate): string {
  return typeof navigator !== 'undefined' && navigator.userAgent.includes('Windows')
    ? 'Windows'
    : t('settings.browser.clientHostedRemote.optionDevice', 'This device')
}

export function AgentRuntimeSetting({
  settings,
  updateSettings,
  refresh,
  wslSupportedPlatform = false,
  wslAvailable = false,
  wslDistros = EMPTY_WSL_DISTROS,
  wslCapabilitiesLoading = false
}: AgentRuntimeSettingProps): React.JSX.Element | null {
  const t = useTranslate()
  const retired = useWslRuntimeRetired()
  const hostsOn = useWslHostsSettingOn()
  const [confirmingLeave, setConfirmingLeave] = useState(false)
  if (!wslSupportedPlatform) {
    return null
  }

  const runtimeDefault = normalizeGlobalWindowsRuntimeDefault(settings.localWindowsRuntimeDefault)
  // Why: WSL runtimes are retired for new choices; a saved WSL default keeps showing.
  const offersWsl = defaultRuntimeOffersWsl(runtimeDefault, retired)
  const nextWslDistro = getNextWslDistro(runtimeDefault, wslDistros)
  const distroOptions = getVisibleDistroOptions(runtimeDefault, wslDistros)
  const updateAgentRuntime = (updates: Partial<GlobalSettings>): void => {
    void Promise.resolve(updateSettings(updates)).then(() => refresh())
  }
  const handleRuntimeChange = (value: AgentRuntimeSegment): void => {
    if (value === 'windows-host') {
      if (defaultLeavesWslForGood(runtimeDefault, value, retired)) {
        setConfirmingLeave(true)
        return
      }
      updateAgentRuntime({ localWindowsRuntimeDefault: { kind: 'windows-host' } })
      return
    }
    if (nextWslDistro) {
      updateAgentRuntime({
        localWindowsRuntimeDefault: { kind: 'wsl', distro: nextWslDistro }
      })
    }
  }

  return (
    <>
      <SettingsRow
        label={t('auto.components.settings.AgentRuntimeSetting.label', 'Agent runtime')}
        alignTop
        description={getDescription(
          runtimeDefault,
          wslAvailable,
          wslCapabilitiesLoading,
          retired,
          hostsOn,
          t
        )}
        control={
          <div className="flex w-52 flex-col items-stretch gap-2">
            <SettingsSegmentedControl<AgentRuntimeSegment>
              ariaLabel={t('auto.components.settings.AgentRuntimeSetting.label', 'Agent runtime')}
              value={runtimeDefault.kind}
              onChange={handleRuntimeChange}
              equalWidth
              options={[
                {
                  value: 'windows-host' as const,
                  label: getHostRuntimeLabel(t)
                },
                {
                  value: 'wsl' as const,
                  label: t('auto.components.settings.AgentRuntimeSetting.wsl', 'WSL'),
                  disabled: wslCapabilitiesLoading || !wslAvailable || !nextWslDistro
                }
              ].filter((option) => option.value !== 'wsl' || offersWsl)}
            />
            {runtimeDefault.kind === 'wsl' ? (
              <Select
                value={runtimeDefault.distro ?? NO_DISTRO_VALUE}
                onValueChange={(distro) => {
                  if (distro !== NO_DISTRO_VALUE) {
                    updateAgentRuntime({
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
                    placeholder={
                      wslCapabilitiesLoading
                        ? t(
                            'auto.components.settings.AgentRuntimeSetting.loadingWsl',
                            'Loading WSL'
                          )
                        : t(
                            'auto.components.settings.AgentRuntimeSetting.selectDistro',
                            'Select distro'
                          )
                    }
                  />
                </SelectTrigger>
                <SelectContent>
                  {!runtimeDefault.distro ? (
                    <SelectItem value={NO_DISTRO_VALUE}>
                      {t(
                        'auto.components.settings.AgentRuntimeSetting.selectDistro',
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
            updateAgentRuntime({ localWindowsRuntimeDefault: { kind: 'windows-host' } })
          }}
          onCancel={() => setConfirmingLeave(false)}
        />
      ) : null}
    </>
  )
}

function getNextWslDistro(
  runtimeDefault: GlobalWindowsRuntimeDefault,
  wslDistros: readonly string[]
): string | null {
  if (runtimeDefault.kind === 'wsl' && runtimeDefault.distro?.trim()) {
    return runtimeDefault.distro.trim()
  }
  return wslDistros.find((distro) => distro.trim().length > 0) ?? null
}

function getVisibleDistroOptions(
  runtimeDefault: GlobalWindowsRuntimeDefault,
  wslDistros: readonly string[]
): string[] {
  const options = [...wslDistros]
  if (
    runtimeDefault.kind === 'wsl' &&
    runtimeDefault.distro &&
    !options.includes(runtimeDefault.distro)
  ) {
    return [runtimeDefault.distro, ...options]
  }
  return options
}

function getDescription(
  runtimeDefault: GlobalWindowsRuntimeDefault,
  wslAvailable: boolean,
  wslCapabilitiesLoading: boolean,
  retired: boolean,
  hostsOn: boolean,
  t: Translate = translate
): string {
  if (runtimeDefault.kind === 'windows-host') {
    const windows = t(
      'auto.components.settings.AgentRuntimeSetting.windowsDescription',
      'Use Windows unless a project specifies another runtime.'
    )
    return retired ? `${windows} ${wslRuntimeRetiredHint(t, hostsOn)}` : windows
  }
  if (!wslAvailable && !wslCapabilitiesLoading) {
    return t(
      'auto.components.settings.AgentRuntimeSetting.wslUnavailable',
      'WSL is not available on this machine.'
    )
  }
  if (!runtimeDefault.distro) {
    return t(
      'auto.components.settings.AgentRuntimeSetting.distroRequired',
      'Choose a WSL distro before projects can inherit WSL.'
    )
  }
  return t(
    'auto.components.settings.AgentRuntimeSetting.wslDescription',
    'Use {{value0}} in WSL unless a project specifies another runtime.',
    { value0: runtimeDefault.distro }
  )
}
