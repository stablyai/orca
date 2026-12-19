import { useId, useState } from 'react'
import { Loader2, RotateCcw } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { Switch } from '../../ui/switch'
import { Textarea } from '../../ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import {
  PLUGIN_SETTING_LIMIT,
  type PluginSettingContribution
} from '../../../../../shared/plugins/contributions/plugin-settings-contribution'
import { pluginSettingState } from '../../../../../shared/plugins/contributions/plugin-settings-values'
import type { PluginJsonValue } from '../../../../../shared/plugins/workers/plugin-host-api'
import { PluginSettingSecret } from './PluginSettingSecret'
import { DetailSection } from './PluginDetailSections'
import {
  usePluginDeclaredSettings,
  type PluginDeclaredSettingsState
} from '../state/use-plugin-declared-settings'

type SettingControlProps = {
  id: string
  setting: PluginSettingContribution
  value: PluginJsonValue | undefined
  disabled: boolean
  onCommit: (value: PluginJsonValue) => void
}

/** Text and numbers commit on blur or Enter, so a half-typed value is never written. */
function TextSetting({
  id,
  setting,
  value,
  disabled,
  onCommit
}: SettingControlProps): React.JSX.Element {
  const shown = value === undefined || value === null ? '' : String(value)
  const [draft, setDraft] = useState<string | null>(null)
  const numeric = setting.type === 'number' || setting.type === 'integer'
  const commit = (): void => {
    if (disabled || draft === null || draft === shown) {
      setDraft(null)
      return
    }
    // An emptied field goes back to the default.
    onCommit(draft === '' ? null : numeric ? Number(draft) : draft)
    setDraft(null)
  }
  const shared = {
    id,
    disabled,
    value: draft ?? shown,
    placeholder: setting.placeholder,
    onChange: (event: { target: { value: string } }) => setDraft(event.target.value),
    onBlur: commit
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
          commit()
        }
      }}
    />
  )
}

function SettingControl(props: SettingControlProps): React.JSX.Element {
  const { id, setting, value, disabled, onCommit } = props
  const t = useTranslate()
  const unavailable = t('components.integrations.statusUnavailable', 'Unavailable')
  if (setting.dynamicOptions && !setting.enum?.length) {
    return (
      <Input
        id={id}
        density="compact"
        className="w-56"
        disabled={disabled}
        readOnly
        value={typeof value === 'string' ? `${unavailable} · ${value}` : unavailable}
      />
    )
  }
  if (setting.type === 'boolean') {
    return (
      <Switch
        disabled={disabled}
        id={id}
        checked={value === true}
        onCheckedChange={(checked) => onCommit(checked)}
      />
    )
  }
  if (setting.enum) {
    const options = setting.enum.map((option, index) => ({
      value: String(option),
      raw: option,
      label: setting.enumLabels?.[index] ?? String(option)
    }))
    const stale =
      setting.dynamicOptions && typeof value === 'string' && !setting.enum.includes(value)
    return (
      <Select
        disabled={disabled}
        value={stale || value === undefined || value === null ? '' : String(value)}
        onValueChange={(next) => {
          const option = options.find((entry) => entry.value === next)
          if (option) {
            onCommit(option.raw)
          }
        }}
      >
        <SelectTrigger id={id} size="sm" className="w-56">
          <SelectValue placeholder={stale ? `${unavailable} · ${value}` : setting.placeholder} />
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
  disabled,
  onReset
}: {
  title: string
  changed: boolean
  disabled: boolean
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
          disabled={disabled}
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
  disabled,
  configured,
  onWrite
}: {
  setting: PluginSettingContribution
  value: PluginJsonValue | undefined
  error: string | undefined
  disabled: boolean
  configured: boolean
  onWrite: (value: PluginJsonValue) => void | Promise<boolean>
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
            <Label htmlFor={id} variant="control" className="min-w-0 wrap-anywhere">
              {setting.title}
            </Label>
            {setting.default !== undefined || setting.dynamicOptions ? (
              <SettingResetButton
                title={setting.title}
                disabled={disabled}
                changed={changed}
                onReset={() => {
                  void onWrite(null)
                }}
              />
            ) : null}
          </div>
          {setting.description ? (
            <p className="mt-0.5 text-xs wrap-anywhere text-muted-foreground">
              {setting.description}
            </p>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center">
          {setting.secret ? (
            <PluginSettingSecret
              id={id}
              disabled={disabled}
              maxLength={setting.maxLength}
              configured={configured}
              onCommit={onWrite}
            />
          ) : (
            <SettingControl
              id={id}
              disabled={disabled}
              setting={setting}
              value={value}
              onCommit={onWrite}
            />
          )}
        </div>
      </div>
      {error ? <p className="mt-1 text-xs text-destructive">{error}</p> : null}
    </div>
  )
}

function SettingActionStatus({
  action
}: {
  action: NonNullable<PluginDeclaredSettingsState['action']>
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <span
      role="status"
      data-state={action.status}
      className="text-xs text-muted-foreground data-[state=success]:text-status-success data-[state=error]:text-destructive data-[state=timeout]:text-status-warning-text"
    >
      {action.status === 'running'
        ? t('components.settings.workspaceCleanup.automatic.runningButton', 'Running…')
        : action.status === 'success'
          ? t('auto.components.automations.AutomationListFilterMenu.succeeded', 'Succeeded')
          : action.status === 'timeout'
            ? t('auto.components.editor.CheckRunDetailsPanel.2f6d8a1c45', 'Timed out')
            : t('settings.project.secrets.statusFailed', 'Failed')}
    </span>
  )
}

function PluginSettingsForm({ pluginKey }: { pluginKey: string }): React.JSX.Element | null {
  const t = useTranslate()
  const [shown, setShown] = useState(PLUGIN_SETTING_LIMIT)
  const { snapshot, errors, refreshing, write, action, runAction } =
    usePluginDeclaredSettings(pluginKey)
  if (!snapshot) {
    return null
  }

  const rows = snapshot.settings
    .flatMap((setting) => {
      const { visible, enabled } = pluginSettingState(setting, snapshot.values)
      return visible ? [{ setting, enabled }] : []
    })
    .sort((a, b) => (a.setting.order ?? 0) - (b.setting.order ?? 0))
  if (rows.length === 0 && !snapshot.actions?.length) {
    return null
  }

  const sections = Map.groupBy(rows.slice(0, shown), (row) => row.setting.section)
  return (
    <DetailSection title={t('auto.components.settings.PluginSettingsSection.title', 'Settings')}>
      {Array.from(sections, ([section, fields]) => (
        <div key={section ?? ''} className="border-t border-border first:border-t-0">
          {section ? (
            <h4 className="bg-muted/40 px-3.5 py-2 text-sm font-semibold wrap-anywhere">
              {section}
            </h4>
          ) : null}
          {Array.from(
            Map.groupBy(fields, (row) => row.setting.group),
            ([group, members]) => (
              <div key={group ?? ''} className="border-t border-border first:border-t-0">
                {group ? (
                  <h5 className="px-3.5 pt-3 text-xs font-medium wrap-anywhere text-muted-foreground">
                    {group}
                  </h5>
                ) : null}
                <div>
                  {members.map(({ setting, enabled }) => (
                    <SettingRow
                      key={setting.key}
                      setting={setting}
                      disabled={
                        !enabled ||
                        (refreshing &&
                          !!(setting.dependsOn || setting.enabledWhen || setting.visibleWhen))
                      }
                      value={
                        Object.hasOwn(snapshot.values, setting.key)
                          ? snapshot.values[setting.key]
                          : undefined
                      }
                      configured={snapshot.configuredSecrets?.includes(setting.key) ?? false}
                      error={Object.hasOwn(errors, setting.key) ? errors[setting.key] : undefined}
                      onWrite={(value) => write(setting, value)}
                    />
                  ))}
                </div>
              </div>
            )
          )}
        </div>
      ))}
      {shown < rows.length ? (
        <Button
          variant="outline"
          size="sm"
          className="mt-3 w-full"
          onClick={() => setShown(shown + PLUGIN_SETTING_LIMIT)}
        >
          {t('auto.components.plugins.PluginBrowseAll.showMore', 'Show more · {{value0}} left', {
            value0: rows.length - shown
          })}
        </Button>
      ) : null}
      {snapshot.actions?.map(({ id, title }) => (
        <div
          key={id}
          className="flex items-center gap-3 border-t border-border px-3.5 py-2.5 first:border-t-0"
        >
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-w-0 shrink"
            disabled={action?.status === 'running'}
            onClick={() => runAction(id)}
          >
            {action?.id === id && action.status === 'running' ? (
              <Loader2 className="animate-spin" />
            ) : null}
            <span className="truncate">{title}</span>
          </Button>
          {action?.id === id ? <SettingActionStatus action={action} /> : null}
        </div>
      ))}
    </DetailSection>
  )
}

/** A revision can change field types and permissions. Discard old drafts and in-flight results. */
export function PluginSettingsSection({
  pluginKey,
  revision
}: {
  pluginKey: string
  revision: string
}): React.JSX.Element {
  return <PluginSettingsForm key={`${pluginKey}:${revision}`} pluginKey={pluginKey} />
}
