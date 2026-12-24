import { useEffect, useRef, useState } from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { Label } from '../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { Button } from '../../ui/button'
import { BellRing, Bot, CircleDot, EyeOff, MessageCircleQuestion, Siren } from 'lucide-react'
import { supportsUnreadIconBadge } from '@/app-shell/platform/unread-icon-badge-support'
import { useAppStore } from '@/store/index'
import {
  MacNotificationPermissionCard,
  useMacNotificationPermissionState
} from '@/components/notifications/mac-notification-permission-card'
import { getAgentStyleLabel, getUnreadBadgeLabel } from './local-notifications-search'
import { NotificationSettingToggle } from './NotificationSettingToggle'
import { NotificationHostToggles } from './NotificationHostToggles'
import { NotificationSoundSection } from './NotificationSoundSection'
import { PerfNoticeToggles } from './PerfNoticeToggles'
import { sendNotificationSettingsTestNotification } from '@/components/notifications/notification-test-delivery'
import { useTranslate } from '@/i18n/use-translate'

type NotificationVolumeDraftState = {
  sourceVolume: number
  draft: number
}

function createNotificationVolumeDraftState(sourceVolume: number): NotificationVolumeDraftState {
  return {
    sourceVolume,
    draft: sourceVolume
  }
}

function resolveNotificationVolumeDraftState(
  state: NotificationVolumeDraftState,
  sourceVolume: number
): NotificationVolumeDraftState {
  return state.sourceVolume === sourceVolume
    ? state
    : createNotificationVolumeDraftState(sourceVolume)
}

type NotificationsPaneProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}

export function NotificationsPane({
  settings,
  updateSettings
}: NotificationsPaneProps): React.JSX.Element {
  const t = useTranslate()
  const notificationSettings = settings.notifications
  const notificationSettingsRef = useRef(notificationSettings)
  const [macPermissionState, setMacPermissionState] = useMacNotificationPermissionState(
    notificationSettings.enabled
  )

  const updateNotificationSettings = async (
    updates: Partial<GlobalSettings['notifications']>
  ): Promise<void> => {
    const nextNotifications = {
      ...notificationSettingsRef.current,
      ...updates
    }
    notificationSettingsRef.current = nextNotifications
    await updateSettings({
      notifications: {
        ...nextNotifications
      }
    })
  }

  useEffect(() => {
    notificationSettingsRef.current = notificationSettings
  }, [notificationSettings])

  const [volumeDraftState, setVolumeDraftState] = useState(() =>
    createNotificationVolumeDraftState(notificationSettings.customSoundVolume)
  )
  const resolvedVolumeDraftState = resolveNotificationVolumeDraftState(
    volumeDraftState,
    notificationSettings.customSoundVolume
  )
  if (resolvedVolumeDraftState !== volumeDraftState) {
    setVolumeDraftState(resolvedVolumeDraftState)
  }
  const volumeDraft = resolvedVolumeDraftState.draft
  const setVolumeDraft = (value: number): void => {
    setVolumeDraftState((current) => ({
      ...resolveNotificationVolumeDraftState(current, notificationSettings.customSoundVolume),
      draft: value
    }))
  }

  const handleVolumeCommit = (value: number): void => {
    if (notificationSettingsRef.current.customSoundVolume !== value) {
      void updateNotificationSettings({ customSoundVolume: value })
    }
  }

  const handleSendTestNotification = async (): Promise<void> => {
    useAppStore.getState().recordFeatureInteraction('notifications')
    const showsMacPermissionCard = macPermissionState !== null
    const outcome = await sendNotificationSettingsTestNotification(
      notificationSettings,
      volumeDraft,
      // Inline delivery state replaces ambiguous macOS banner-check toasts.
      showsMacPermissionCard ? { suppressSystemPermissionToasts: true } : undefined
    )
    if (!showsMacPermissionCard) {
      return
    }
    if (outcome === 'delivered') {
      setMacPermissionState('enabled')
    } else if (outcome === 'not-displayed') {
      setMacPermissionState('blocked')
    }
  }

  return (
    <>
      {macPermissionState !== null ? (
        <MacNotificationPermissionCard state={macPermissionState} />
      ) : null}
      <SettingsGroup>
        <NotificationSettingToggle
          label={t('auto.components.settings.NotificationsPane.9c41a0d367', 'Enable notifications')}
          description={
            getRendererAppPlatform() === 'win32'
              ? t(
                  'settings.notifications.agentStyle.enabled',
                  'Desktop notifications for background events.'
                )
              : t(
                  'auto.components.settings.NotificationsPane.deff6d30da',
                  'Native system notifications for background events.'
                )
          }
          checked={notificationSettings.enabled}
          onToggle={() => {
            if (!notificationSettings.enabled) {
              useAppStore.getState().recordFeatureInteraction('notifications')
            }
            void updateNotificationSettings({ enabled: !notificationSettings.enabled })
          }}
        />

        {getRendererAppPlatform() === 'win32' && (
          <div data-settings-row="" className="space-y-2 py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label htmlFor="agent-notification-style">{getAgentStyleLabel(t)}</Label>
              <Select
                value={notificationSettings.windowsAgentPopups ? 'popup' : 'system'}
                disabled={!notificationSettings.enabled}
                onValueChange={(value) =>
                  void updateNotificationSettings({ windowsAgentPopups: value === 'popup' })
                }
              >
                <SelectTrigger id="agent-notification-style" size="sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="system">
                    {t('settings.notifications.agentStyle.system', 'Windows notifications')}
                  </SelectItem>
                  <SelectItem value="popup">
                    {t('settings.notifications.agentStyle.popup', 'Orca popups')}
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
            <p className="text-xs text-muted-foreground">
              {t(
                'settings.notifications.agentStyle.description',
                'Orca popups show message previews over other apps, even when Windows banners are off. They skip Notification Center and the system sound.'
              )}
            </p>
          </div>
        )}

        <NotificationSettingToggle
          icon={<Bot className="size-4" />}
          label={t('auto.components.settings.NotificationsPane.0acae1066d', 'Agent task complete')}
          description={t(
            'auto.components.settings.NotificationsPane.55f901a59b',
            'A coding agent finishes and becomes idle.'
          )}
          checked={notificationSettings.agentTaskComplete}
          disabled={!notificationSettings.enabled}
          onToggle={() =>
            void updateNotificationSettings({
              agentTaskComplete: !notificationSettings.agentTaskComplete
            })
          }
        />

        <NotificationSettingToggle
          icon={<MessageCircleQuestion className="size-4" />}
          label={t('auto.components.settings.NotificationsPane.05f5c5ab50', 'Agent needs input')}
          description={t(
            'auto.components.settings.NotificationsPane.e1b1724793',
            'A coding agent asks for permission or has a question.'
          )}
          checked={notificationSettings.agentNeedsInput}
          disabled={!notificationSettings.enabled}
          onToggle={() =>
            void updateNotificationSettings({
              agentNeedsInput: !notificationSettings.agentNeedsInput
            })
          }
        />

        <NotificationSettingToggle
          icon={<Siren className="size-4" />}
          label={t('auto.components.settings.NotificationsPane.6bc7bd7b6e', 'Terminal bell')}
          description={t(
            'auto.components.settings.NotificationsPane.b6fc369244',
            'A background terminal emits a bell character.'
          )}
          checked={notificationSettings.terminalBell}
          disabled={!notificationSettings.enabled}
          onToggle={() =>
            void updateNotificationSettings({
              terminalBell: !notificationSettings.terminalBell
            })
          }
        />

        <NotificationHostToggles
          mutedNotificationSourceIds={notificationSettings.mutedNotificationSourceIds}
          disabled={!notificationSettings.enabled}
          onChange={(hostIds, muted) =>
            void updateNotificationSettings({
              mutedNotificationSourceIds: muted
                ? [
                    ...new Set([
                      ...notificationSettingsRef.current.mutedNotificationSourceIds,
                      ...hostIds
                    ])
                  ]
                : notificationSettingsRef.current.mutedNotificationSourceIds.filter(
                    (id) => !hostIds.includes(id)
                  )
            })
          }
        />

        <NotificationSettingToggle
          icon={<EyeOff className="size-4" />}
          label={t(
            'auto.components.settings.NotificationsPane.3b77513cd0',
            'Notify about hidden workspaces'
          )}
          description={t(
            'auto.components.settings.NotificationsPane.e4b5e909ff',
            'Turn off to mute desktop and phone alerts and hide unread dots for workspaces hidden by the sidebar’s Hide switches.'
          )}
          checked={notificationSettings.notifyHiddenWorkspaces}
          onToggle={() =>
            void updateNotificationSettings({
              notifyHiddenWorkspaces: !notificationSettings.notifyHiddenWorkspaces
            })
          }
        />

        {supportsUnreadIconBadge() ? (
          <NotificationSettingToggle
            icon={<CircleDot className="size-4" />}
            label={getUnreadBadgeLabel(t)}
            description={t(
              'settings.notifications.dockUnreadBadge.description',
              'Count workspaces with unread activity. Off by default.'
            )}
            checked={notificationSettings.dockUnreadBadge}
            onToggle={() =>
              void updateNotificationSettings({
                dockUnreadBadge: !notificationSettings.dockUnreadBadge
              })
            }
          />
        ) : null}

        <NotificationSoundSection
          notificationSettings={notificationSettings}
          notificationsEnabled={notificationSettings.enabled}
          volumeDraft={volumeDraft}
          onVolumeDraftChange={setVolumeDraft}
          onVolumeCommit={handleVolumeCommit}
          onUpdateNotificationSettings={updateNotificationSettings}
        />

        <NotificationSettingToggle
          label={t('auto.components.settings.NotificationsPane.badd7ed4cf', 'Mute while focused')}
          description={t(
            'auto.components.settings.NotificationsPane.2772d2f257',
            'Skip notifications when the triggering worktree is already visible.'
          )}
          checked={notificationSettings.suppressWhenFocused}
          disabled={!notificationSettings.enabled}
          onToggle={() =>
            void updateNotificationSettings({
              suppressWhenFocused: !notificationSettings.suppressWhenFocused
            })
          }
        />

        <PerfNoticeToggles settings={settings} />

        <div data-settings-row="" className="flex flex-wrap items-center gap-2 py-2">
          <Button
            variant="outline"
            size="sm"
            disabled={!notificationSettings.enabled}
            onClick={() => void handleSendTestNotification()}
            className="h-auto min-h-8 max-w-full whitespace-normal"
          >
            <BellRing className="size-3.5" />
            {t('auto.components.settings.NotificationsPane.f5b0498e1f', 'Send test notification')}
          </Button>
        </div>
      </SettingsGroup>
    </>
  )
}
