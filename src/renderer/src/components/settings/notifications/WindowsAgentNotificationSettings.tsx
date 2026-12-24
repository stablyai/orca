import { useEffect, useState } from 'react'
import {
  AGENT_POPUP_POSITIONS,
  type AgentPopupDisplay,
  type AgentPopupDisplayChoice
} from '../../../../../shared/notifications/agent-popup'
import type { NotificationSettings } from '../../../../../shared/notifications/notification-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { Label } from '../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { getAgentStyleLabel } from './local-notifications-search'

type Props = {
  settings: NotificationSettings
  onChange: (updates: Partial<NotificationSettings>) => Promise<void>
}

type Option<T> = { value: T; label: string; disabled?: boolean }

function NotificationSelect<T extends string | number>({
  id,
  label,
  description,
  value,
  options,
  disabled,
  onChange
}: {
  id: string
  label: string
  description?: string
  value: T
  options: Option<T>[]
  disabled: boolean
  onChange: (value: T) => void
}): React.JSX.Element {
  return (
    <div data-settings-row="" className="space-y-2 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label htmlFor={id}>{label}</Label>
        <Select
          value={String(value)}
          disabled={disabled}
          onValueChange={(next) => {
            const selected = options.find((option) => String(option.value) === next)
            if (selected && !selected.disabled) {
              onChange(selected.value)
            }
          }}
        >
          <SelectTrigger id={id} size="sm" className="max-w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {options.map((option) => (
              <SelectItem
                key={option.value}
                value={String(option.value)}
                disabled={option.disabled}
              >
                <span className="truncate">{option.label}</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {description && <p className="text-xs text-muted-foreground">{description}</p>}
    </div>
  )
}

export function WindowsAgentNotificationSettings({ settings, onChange }: Props): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <NotificationSelect
        id="agent-notification-style"
        label={getAgentStyleLabel(t)}
        description={
          settings.windowsAgentPopups
            ? t(
                'settings.notifications.agentStyle.description',
                'Orca popups show message previews over other apps, even when Windows banners are off. They skip Notification Center and the system sound.'
              )
            : t(
                'settings.notifications.agentStyle.systemHelp',
                'Windows controls which display and corner show notification banners.'
              )
        }
        disabled={!settings.enabled}
        value={settings.windowsAgentPopups ? 'popup' : 'system'}
        options={[
          {
            value: 'system',
            label: t('settings.notifications.agentStyle.system', 'Windows Notification Center')
          },
          { value: 'popup', label: t('settings.notifications.agentStyle.popup', 'Orca popups') }
        ]}
        onChange={(value) => void onChange({ windowsAgentPopups: value === 'popup' })}
      />
      {settings.windowsAgentPopups && <PopupPlacement settings={settings} onChange={onChange} />}
    </>
  )
}

function PopupPlacement({ settings, onChange }: Props): React.JSX.Element {
  const t = useTranslate()
  const [displays, setDisplays] = useState<AgentPopupDisplay[] | null>(null)

  useEffect(() => {
    // 분리와 재연결이 연달아 일어나면 마지막 조회 결과만 반영한다.
    let latest: Promise<AgentPopupDisplay[]> | null = null
    const refresh = (): void => {
      const request = window.api.notifications.listPopupDisplays()
      latest = request
      void request.then(
        (next) => {
          if (request === latest) {
            setDisplays(next)
          }
        },
        (error: unknown) => {
          if (request === latest) {
            console.warn('[notifications] Could not list popup displays', error)
            setDisplays([])
          }
        }
      )
    }
    const unsubscribe = window.api.notifications.onPopupDisplaysChanged(refresh)
    refresh()
    return () => {
      latest = null
      unsubscribe()
    }
  }, [])

  const display = settings.windowsAgentPopupDisplay
  const options: Option<AgentPopupDisplayChoice>[] = [
    {
      value: 'window',
      label: t('settings.notifications.agentStyle.window', 'Display with the task window')
    },
    { value: 'primary', label: t('settings.notifications.agentStyle.primary', 'Primary display') }
  ]
  displays?.forEach(({ id, label, primary }, index) => {
    const number = index + 1
    const name = label
      ? t('settings.notifications.agentStyle.displayName', '{{number}}. {{name}}', {
          number,
          name: label
        })
      : t('settings.notifications.agentStyle.unnamed', 'Display {{number}}', { number })
    options.push({
      value: id,
      label: primary
        ? t('settings.notifications.agentStyle.primaryName', '{{name}} (primary)', { name })
        : name
    })
  })
  const unavailable =
    typeof display === 'number' && !options.some((option) => option.value === display)
  if (unavailable) {
    options.push({
      value: display,
      disabled: true,
      label:
        displays === null
          ? t('settings.notifications.agentStyle.loading', 'Loading displays')
          : t('settings.notifications.agentStyle.unavailable', 'Selected display disconnected')
    })
  }
  const corners = {
    'top-left': t('settings.notifications.agentStyle.topLeft', 'Top left'),
    'top-right': t('settings.notifications.agentStyle.topRight', 'Top right'),
    'bottom-left': t('settings.notifications.agentStyle.bottomLeft', 'Bottom left'),
    'bottom-right': t('settings.notifications.agentStyle.bottomRight', 'Bottom right')
  }

  return (
    <>
      <NotificationSelect
        id="agent-popup-display"
        label={t('settings.notifications.agentStyle.display', 'Popup display')}
        disabled={!settings.enabled}
        value={display}
        options={options}
        description={
          displays?.length === 0
            ? t('settings.notifications.agentStyle.loadError', 'Could not load displays')
            : unavailable && displays
              ? t(
                  'settings.notifications.agentStyle.fallback',
                  'New popups use the primary display until the selected display reconnects.'
                )
              : undefined
        }
        onChange={(value) => void onChange({ windowsAgentPopupDisplay: value })}
      />
      <NotificationSelect
        id="agent-popup-position"
        label={t('settings.notifications.agentStyle.position', 'Popup position')}
        disabled={!settings.enabled}
        value={settings.windowsAgentPopupPosition}
        options={AGENT_POPUP_POSITIONS.map((value) => ({ value, label: corners[value] }))}
        onChange={(value) => void onChange({ windowsAgentPopupPosition: value })}
      />
    </>
  )
}
