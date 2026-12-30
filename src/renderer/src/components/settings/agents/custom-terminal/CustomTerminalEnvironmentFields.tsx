import { Plus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'

export type CustomTerminalEnvRow = {
  key: string
  name: string
  value: string
  saved: boolean
  dirty: boolean
  removed: boolean
}

type CustomTerminalEnvironmentFieldsProps = {
  rows: readonly CustomTerminalEnvRow[]
  pending: boolean
  onChangeRow: (key: string, patch: Partial<CustomTerminalEnvRow>) => void
  onRemoveRow: (key: string) => void
  onAddRow: () => void
}

export function CustomTerminalEnvironmentFields({
  rows,
  pending,
  onChangeRow,
  onRemoveRow,
  onAddRow
}: CustomTerminalEnvironmentFieldsProps): React.JSX.Element {
  const t = useTranslate()
  const activeCount = rows.filter((row) => !row.removed).length
  return (
    <div className="space-y-2">
      <Label variant="dialog-field">
        {t('settings.agents.customTerminal.form.environment', 'Environment')}
      </Label>
      {rows.map((row) => (
        <div key={row.key} className="flex items-center gap-2">
          <Input
            aria-label={t('settings.agents.customTerminal.form.envVarName', 'Variable name')}
            placeholder={t('settings.agents.customTerminal.form.envNamePlaceholder', 'APP_PROFILE')}
            value={row.name}
            readOnly={row.saved}
            disabled={pending || (row.saved && row.removed)}
            onChange={(event) => onChangeRow(row.key, { name: event.target.value, dirty: true })}
          />
          <Input
            aria-label={t('settings.agents.customTerminal.form.envVarValue', 'Variable value')}
            placeholder={
              row.saved
                ? t(
                    'settings.agents.customTerminal.form.envSavedPlaceholder',
                    'Saved on host — type to replace'
                  )
                : t('settings.agents.customTerminal.form.envValuePlaceholder', 'Value')
            }
            value={row.value}
            disabled={pending || row.removed}
            onChange={(event) => onChangeRow(row.key, { value: event.target.value, dirty: true })}
          />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={pending}
            aria-label={
              row.removed
                ? t('settings.agents.customTerminal.form.undoRemove', 'Undo remove')
                : t('settings.agents.customTerminal.form.removeVariable', 'Remove variable')
            }
            onClick={() => onRemoveRow(row.key)}
          >
            {row.removed ? (
              t('settings.agents.customTerminal.form.undo', 'Undo')
            ) : (
              <X className="size-3.5" />
            )}
          </Button>
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={pending || activeCount >= 32}
        onClick={onAddRow}
      >
        <Plus className="size-3.5" />
        {t('settings.agents.customTerminal.form.addVariable', 'Add variable')}
      </Button>
    </div>
  )
}
