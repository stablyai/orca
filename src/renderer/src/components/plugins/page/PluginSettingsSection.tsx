import { useId, useState } from 'react'
import { RotateCcw } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useSaveBeforeWindowClose } from '@/app-shell/shutdown/use-save-before-window-close'
import { useSaveOnClose } from '@/app-shell/shutdown/use-save-on-close'
import { Button } from '../../ui/button'
import { Collapse } from '../../ui/collapse'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { Switch } from '../../ui/switch'
import { Textarea } from '../../ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import type { PluginSettingContribution } from '../../../../../shared/plugins/contributions/plugin-settings-contribution'
import type { PluginJsonValue } from '../../../../../shared/plugins/workers/plugin-host-api'
import { DetailSection } from './PluginDetailSections'
import { usePluginDeclaredSettings } from '../state/use-plugin-declared-settings'

type SettingControlProps = {
  id: string
  setting: PluginSettingContribution
  value: PluginJsonValue | undefined
  onCommit: (value: PluginJsonValue) => void | Promise<void>
}

/** Text and numbers commit on blur or Enter, so a half-typed value is never written. */
function TextSetting({ id, setting, value, onCommit }: SettingControlProps): React.JSX.Element {
  const shown = value === undefined || value === null ? '' : String(value)
  const [draft, setDraft] = useState<string | null>(null)
  const numeric = setting.type === 'number' || setting.type === 'integer'
  const unsaved = draft !== null && draft !== shown
  const commit = async (unreadable: boolean): Promise<void> => {
    if (unsaved && !unreadable) {
      // An emptied field goes back to the default.
      await onCommit(draft === '' ? null : numeric ? Number(draft) : draft)
    }
    // Text typed during the save stays.
    setDraft((latest) => (latest === draft ? null : latest))
  }
  // Without a blur, a blank number may be a half-typed one.
  const save = unsaved ? () => commit(numeric && draft === '') : null
  useSaveOnClose(save)
  useSaveBeforeWindowClose(draft, async () => save?.())
  const shared = {
    id,
    value: draft ?? shown,
    placeholder: setting.placeholder,
    onChange: (event: { target: { value: string } }) => setDraft(event.target.value),
    // A number input reads "7e" as '', which would bring the default back.
    onBlur: (event: { target: { validity: ValidityState } }) =>
      void commit(event.target.validity.badInput)
  }
  return setting.multiline ? (
    <Textarea {...shared} rows={3} />
  ) : (
    <Input
      {...shared}
      type={numeric ? 'number' : 'text'}
      min={setting.minimum}
      max={setting.maximum}
      step={setting.type === 'integer' ? 1 : undefined}
      maxLength={setting.maxLength}
      density="compact"
      className="w-56"
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          void commit(event.currentTarget.validity.badInput)
        }
      }}
    />
  )
}

function SettingControl(props: SettingControlProps): React.JSX.Element {
  const { id, setting, value, onCommit } = props
  if (setting.type === 'boolean') {
    return (
      <Switch id={id} checked={value === true} onCheckedChange={(checked) => onCommit(checked)} />
    )
  }
  if (setting.enum) {
    const options = setting.enum.map((option, index) => ({
      value: String(option),
      raw: option,
      label: setting.enumLabels?.[index] ?? String(option)
    }))
    return (
      <Select
        value={value === undefined || value === null ? undefined : String(value)}
        onValueChange={(next) => {
          const option = options.find((entry) => entry.value === next)
          if (option) {
            onCommit(option.raw)
          }
        }}
      >
        <SelectTrigger id={id} size="sm" className="w-56">
          <SelectValue placeholder={setting.placeholder} />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    )
  }
  return <TextSetting {...props} />
}

/** Stays mounted at the default so showing it never shifts the title or the control. */
function SettingResetButton({
  title,
  changed,
  onReset
}: {
  title: string
  changed: boolean
  onReset: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          className={cn('-my-0.5', !changed && 'invisible')}
          aria-label={t(
            'auto.components.settings.PluginSettingsSection.resetSetting',
            'Reset {{title}} to default',
            { title }
          )}
          onClick={onReset}
        >
          <RotateCcw />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {t('auto.components.settings.PluginSettingsSection.reset', 'Reset')}
      </TooltipContent>
    </Tooltip>
  )
}

function SettingRow({
  setting,
  value,
  error,
  onWrite
}: {
  setting: PluginSettingContribution
  value: PluginJsonValue | undefined
  error: string | undefined
  onWrite: (value: PluginJsonValue) => void | Promise<void>
}): React.JSX.Element {
  const id = useId()
  const changed = value !== undefined && value !== (setting.default ?? undefined)
  const stacked = setting.multiline === true
  return (
    <div className="border-t border-border px-3.5 py-2.5 text-sm first:border-t-0">
      <div
        data-stacked={stacked}
        className="flex items-center gap-3 data-[stacked=true]:flex-col data-[stacked=true]:items-stretch"
      >
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-start gap-1">
            <Label htmlFor={id} variant="control" className="min-w-0">
              {setting.title}
            </Label>
            {setting.default !== undefined ? (
              <SettingResetButton
                title={setting.title}
                changed={changed}
                onReset={() => onWrite(null)}
              />
            ) : null}
          </div>
          {setting.description ? (
            <p className="mt-0.5 text-xs text-muted-foreground">{setting.description}</p>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center">
          <SettingControl id={id} setting={setting} value={value} onCommit={onWrite} />
        </div>
      </div>
      <Collapse open={Boolean(error)}>
        <p className="pt-1 text-xs text-destructive">{error}</p>
      </Collapse>
    </div>
  )
}

/** `contributes.settings`, edited here by the person; the plugin reads them with `settings.get`. */
export function PluginSettingsSection({
  pluginKey,
  revision
}: {
  pluginKey: string
  /** Re-reads when the installed plugin changes. */
  revision: string
}): React.JSX.Element {
  const t = useTranslate()
  const { snapshot, errors, write } = usePluginDeclaredSettings(pluginKey, revision)
  const hasSettings = Boolean(snapshot && snapshot.settings.length > 0)
  return (
    <Collapse open={hasSettings}>
      {snapshot && snapshot.settings.length > 0 ? (
        <div className="pt-6">
          <DetailSection
            className="mt-0"
            title={t('auto.components.settings.PluginSettingsSection.title', 'Settings')}
          >
            {snapshot.settings.map((setting) => (
              <SettingRow
                key={setting.key}
                setting={setting}
                value={snapshot.values[setting.key]}
                error={errors[setting.key]}
                onWrite={(value) => write(setting.key, value)}
              />
            ))}
          </DetailSection>
        </div>
      ) : null}
    </Collapse>
  )
}
