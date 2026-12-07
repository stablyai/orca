import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'

export type CustomCliFormState = {
  binary: string
  nativePath: string
  configEnvVar: string
  readonlyText: string
  deniedText: string
}

export function customFormToConfig(form: CustomCliFormState) {
  const splitList = (text: string): string[] =>
    text
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
  const readonlySubcommands = splitList(form.readonlyText)
  const deniedSubcommands = splitList(form.deniedText)
  return {
    binary: form.binary.trim(),
    nativePath: form.nativePath.trim(),
    ...(form.configEnvVar.trim() ? { configEnvVar: form.configEnvVar.trim().toUpperCase() } : {}),
    ...(readonlySubcommands.length > 0 ? { readonlySubcommands } : {}),
    ...(deniedSubcommands.length > 0 ? { deniedSubcommands } : {})
  }
}

type CliVaultCustomFieldsProps = {
  value: CustomCliFormState
  onChange: (next: CustomCliFormState) => void
  disabled?: boolean
}

export function CliVaultCustomFields({
  value,
  onChange,
  disabled = false
}: CliVaultCustomFieldsProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-2.5 rounded-md border border-border/60 bg-muted/20 p-3">
      <div className="grid grid-cols-2 gap-2.5">
        <div className="space-y-1">
          <label className="text-xs font-medium text-muted-foreground">
            {t('settings.cliVault.customBinaryLabel', 'CLI binary name')}
          </label>
          <Input
            value={value.binary}
            disabled={disabled}
            onChange={(e) => onChange({ ...value, binary: e.target.value })}
            placeholder={t('settings.cliVault.customBinaryPlaceholder', 'doppler')}
          />
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium text-muted-foreground">
            {t('settings.cliVault.customPathLabel', 'Credential path in home')}
          </label>
          <Input
            value={value.nativePath}
            disabled={disabled}
            onChange={(e) => onChange({ ...value, nativePath: e.target.value })}
            placeholder={t('settings.cliVault.customPathPlaceholder', '.config/doppler')}
          />
        </div>
      </div>
      <div className="space-y-1">
        <label className="text-xs font-medium text-muted-foreground">
          {t('settings.cliVault.customEnvVarLabel', 'Config env var (optional)')}
        </label>
        <Input
          value={value.configEnvVar}
          disabled={disabled}
          onChange={(e) => onChange({ ...value, configEnvVar: e.target.value.toUpperCase() })}
          placeholder={t('settings.cliVault.customEnvVarPlaceholder', 'DOPPLER_CONFIG_DIR')}
        />
      </div>
      <div className="grid grid-cols-2 gap-2.5">
        <div className="space-y-1">
          <label className="text-xs font-medium text-muted-foreground">
            {t('settings.cliVault.customReadonlyLabel', 'Read-only subcommands')}
          </label>
          <Input
            value={value.readonlyText}
            disabled={disabled}
            onChange={(e) => onChange({ ...value, readonlyText: e.target.value })}
            placeholder={t('settings.cliVault.customReadonlyPlaceholder', 'list, get, whoami')}
          />
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium text-muted-foreground">
            {t('settings.cliVault.customDeniedLabel', 'Blocked subcommands')}
          </label>
          <Input
            value={value.deniedText}
            disabled={disabled}
            onChange={(e) => onChange({ ...value, deniedText: e.target.value })}
            placeholder={t('settings.cliVault.customDeniedPlaceholder', 'secrets download, token')}
          />
        </div>
      </div>
      <p className="text-2xs text-muted-foreground">
        {t(
          'settings.cliVault.customSecurityHint',
          'Shells and file utilities are blocked. All matched files are sealed in Orca, materialized only in RAM, and scrubbed from command output.'
        )}
      </p>
    </div>
  )
}
