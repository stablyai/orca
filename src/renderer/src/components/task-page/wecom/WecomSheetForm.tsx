import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import {
  normalizeWecomConfig,
  type WecomSmartsheetConfig
} from '../../../../../shared/wecom/wecom-smartsheet'

export function WecomSheetForm({
  config,
  busy,
  onConnect,
  onCancel
}: {
  config?: WecomSmartsheetConfig
  busy: boolean
  onConnect: (config: WecomSmartsheetConfig) => Promise<void>
  onCancel?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState<WecomSmartsheetConfig>(
    config ?? {
      url: '',
      sheetTitle: '',
      titleField: '',
      statusField: '',
      assigneeField: '',
      descriptionField: ''
    }
  )
  const [error, setError] = useState<string | null>(null)
  const fields: { key: keyof WecomSmartsheetConfig; label: string; required?: boolean }[] = [
    { key: 'url', label: t('tasks.wecom.url', 'Smart sheet link'), required: true },
    { key: 'sheetTitle', label: t('tasks.wecom.sheetTitle', 'Sheet name'), required: true },
    { key: 'titleField', label: t('tasks.wecom.titleField', 'Task title column'), required: true },
    { key: 'statusField', label: t('tasks.wecom.statusField', 'Status column (optional)') },
    { key: 'assigneeField', label: t('tasks.wecom.assigneeField', 'Assignee column (optional)') },
    {
      key: 'descriptionField',
      label: t('tasks.wecom.descriptionField', 'Description column (optional)')
    }
  ]
  return (
    <form
      className="flex max-w-lg flex-col gap-4 p-4"
      onSubmit={(event) => {
        event.preventDefault()
        setError(null)
        void (async () => {
          try {
            await onConnect(normalizeWecomConfig(draft))
          } catch (failure) {
            setError(failure instanceof Error ? failure.message : String(failure))
          }
        })()
      }}
    >
      <h2 className="text-sm font-semibold">
        {t('tasks.wecom.connect', 'Connect WeCom smart sheet')}
      </h2>
      <p className="text-xs text-muted-foreground">
        {t(
          'tasks.wecom.setup',
          'Install @wecom/cli and authorize it in a terminal with wecom-cli auth init. Enter the exact sheet and column names below.'
        )}
      </p>
      {fields.map(({ key, label, required }) => (
        <div key={key} className="flex flex-col gap-2">
          <Label htmlFor={`wecom-${key}`}>{label}</Label>
          <Input
            id={`wecom-${key}`}
            required={required}
            disabled={busy}
            maxLength={2048}
            value={draft[key]}
            onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
          />
        </div>
      ))}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={busy}>
          {busy
            ? t('tasks.wecom.connecting', 'Connecting…')
            : t('tasks.wecom.connect', 'Connect WeCom smart sheet')}
        </Button>
        {onCancel ? (
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onCancel}>
            {t('tasks.wecom.cancel', 'Cancel')}
          </Button>
        ) : null}
      </div>
    </form>
  )
}
