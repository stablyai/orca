import type { Translate } from '@/i18n/use-translate'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { getHostSettingOverride } from '#shared/execution-host/host-setting-overrides'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { SettingsStoreModel } from './use-settings-store-model'
import type { SettingsInteractionController } from './use-settings-interaction-controller'
import type { SettingsNavigationModel } from '../navigation/use-settings-navigation-model'
import type { SettingsTerminalModel } from './use-settings-terminal-model'
import type { SettingsNavigationActions, SettingsViewModel } from './settings-view-model'

export type LoadedSettingsStoreModel = Omit<SettingsStoreModel, 'settings'> & {
  settings: GlobalSettings
}

export type SettingsRenderContext = {
  model: LoadedSettingsStoreModel
  interactions: SettingsInteractionController
  navigation: SettingsNavigationModel
  terminal: SettingsTerminalModel
  actions: SettingsNavigationActions
  view: SettingsViewModel
}

export function getAdvancedSettingsDescription(
  model: LoadedSettingsStoreModel,
  t: Translate
): string {
  const serverName = getSettingsHostServerName(model, t)
  return serverName === null
    ? t(
        'auto.components.settings.Settings.499c1cd7f9',
        'Low-level compatibility settings for troubleshooting.'
      )
    : t(
        'components.settings.advanced.localOnlyNotice',
        'Compatibility settings apply to this computer only. {{host}} keeps its own settings.',
        { host: serverName }
      )
}

export function getNestedSectionBack(
  { model, actions }: Pick<SettingsRenderContext, 'model' | 'actions'>,
  t: Translate
): { label: string; onBack: () => void } | undefined {
  return model.settingsSearchQuery.trim()
    ? undefined
    : {
        label: t('settings.breadcrumb.back', 'Back to {{label}}', {
          label: t('auto.components.settings.Settings.7807c11c4d', 'General')
        }),
        onBack: () => void actions.scrollToSection('general')
      }
}

/** Name of the remote host Settings is scoped to, or null when scoped to this computer. */
export function getSettingsHostServerName(
  model: LoadedSettingsStoreModel,
  t: Translate
): string | null {
  const { target } = model.settingsHostScope
  if (target.kind !== 'environment') {
    return null
  }
  const override = getHostSettingOverride(
    model.settings,
    toRuntimeExecutionHostId(target.environmentId),
    'displayLabel'
  )
  return (
    override ??
    (model.runtimeEnvironments.find((entry) => entry.id === target.environmentId)?.name ||
      t('components.settings.notifications.server.fallbackHost', 'this server'))
  )
}
