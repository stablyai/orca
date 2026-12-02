import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import {
  normalizeOpenShellSettings,
  type OpenShellSettings
} from '../../../../../../shared/remote-runtime/openshell/openshell-recipe'
import { useTranslate } from '@/i18n/use-translate'
import { Label } from '../../../ui/label'
import { Switch } from '@/components/ui/switch'
import { getExperimentalSearchEntry } from '../../advanced/experimental-search'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { DebouncedSettingsTextInput } from '../../form-controls/DebouncedSettingsTextInput'
import { OpenShellAccessRequests } from './OpenShellAccessRequests'

type OpenShellExperimentalSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

type TextField = Exclude<keyof OpenShellSettings, 'enabled'>

export function OpenShellExperimentalSetting({
  settings,
  updateSettings
}: OpenShellExperimentalSettingProps): React.JSX.Element {
  const t = useTranslate()
  const entry = getExperimentalSearchEntry().openShell
  const openShell = normalizeOpenShellSettings(settings.openShell)
  const update = (patch: Partial<OpenShellSettings>): void =>
    updateSettings({ openShell: { ...openShell, ...patch } })

  const fields: { key: TextField; label: string; placeholder: string; hint: string }[] = [
    {
      key: 'image',
      label: t('auto.components.settings.openShell.imageLabel', 'Sandbox image'),
      placeholder: t(
        'auto.components.settings.openShell.imagePlaceholder',
        'localhost/orca-openshell:latest'
      ),
      hint: t(
        'auto.components.settings.openShell.imageHint',
        'Required. The image needs git, Node.js 18 or later, and npm.'
      )
    },
    {
      key: 'gateway',
      label: t('auto.components.settings.openShell.gatewayLabel', 'Gateway'),
      placeholder: t('auto.components.settings.openShell.gatewayPlaceholder', 'Active gateway'),
      hint: t(
        'auto.components.settings.openShell.gatewayHint',
        'A gateway name from openshell gateway list. Leave empty to use the active one.'
      )
    },
    {
      key: 'policyPath',
      label: t('auto.components.settings.openShell.policyLabel', 'Policy file'),
      placeholder: t('auto.components.settings.openShell.policyPlaceholder', 'Default policy'),
      hint: t(
        'auto.components.settings.openShell.policyHint',
        'Path to a sandbox policy YAML; it must allow read-write /dev/pts and /dev/ptmx for terminals. Orca’s default allows those and blocks all outbound network access.'
      )
    },
    {
      key: 'providers',
      label: t('auto.components.settings.openShell.providersLabel', 'Credential providers'),
      placeholder: t(
        'auto.components.settings.openShell.providersPlaceholder',
        'claude-code github'
      ),
      hint: t(
        'auto.components.settings.openShell.providersHint',
        'OpenShell provider names to attach, separated by spaces.'
      )
    }
  ]

  return (
    <SearchableSetting
      title={entry.title}
      description={entry.description}
      keywords={entry.keywords}
      className="max-w-none space-y-4 py-3"
      id="openshell"
    >
      <div className="flex max-w-3xl items-start justify-between gap-4">
        <div className="min-w-0 shrink space-y-0.5">
          <Label>{entry.title}</Label>
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.settings.openShell.description',
              'Adds an OpenShell sandbox option under Run on. Each workspace gets its own sandbox, created with the openshell CLI and deleted with the workspace.'
            )}
          </p>
        </div>
        <Switch
          checked={openShell.enabled}
          aria-label={t('auto.components.settings.openShell.toggleLabel', 'Toggle OpenShell')}
          onCheckedChange={() => update({ enabled: !openShell.enabled })}
        />
      </div>
      {openShell.enabled ? (
        <div className="grid max-w-3xl gap-4">
          {fields.map((field) => (
            <div key={field.key} className="grid gap-1.5">
              <Label htmlFor={`openshell-${field.key}`}>{field.label}</Label>
              <DebouncedSettingsTextInput
                id={`openshell-${field.key}`}
                value={openShell[field.key]}
                placeholder={field.placeholder}
                spellCheck={false}
                commit={(next) => update({ [field.key]: next })}
              />
              <p className="text-xs text-muted-foreground">{field.hint}</p>
            </div>
          ))}
          <OpenShellAccessRequests />
        </div>
      ) : null}
    </SearchableSetting>
  )
}
