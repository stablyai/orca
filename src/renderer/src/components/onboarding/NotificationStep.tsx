import { useCallback, useId, useRef, useState } from 'react'
import { BellRing, Upload } from 'lucide-react'
import { toast } from 'sonner'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { usesCustomNotificationSound } from '../../../../shared/notifications/notification-settings-types'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { sendNotificationSettingsTestNotification } from '@/components/notifications/notification-test-delivery'
import { getNotificationSoundOptions } from '@/components/notifications/notification-sound-options'
import {
  MacNotificationPermissionCard,
  useMacNotificationPermissionState
} from '@/components/notifications/mac-notification-permission-card'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'

type NotificationStepProps = {
  settings: GlobalSettings | null
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void> | void
}

const CHOOSE_CUSTOM_SOUND_VALUE = 'choose-custom-file'

export function NotificationStep({
  settings,
  updateSettings
}: NotificationStepProps): React.JSX.Element {
  const t = useTranslate()
  const soundLabelId = useId()
  const notificationSettings = settings?.notifications
  const notificationSettingsRef = useRef(notificationSettings)
  // Unloaded settings use enabled’s default so fresh-install permission checks can start immediately.
  const [macPermissionState, setMacPermissionState] = useMacNotificationPermissionState(
    notificationSettings?.enabled !== false
  )
  const [isPickingSound, setIsPickingSound] = useState(false)
  const [selectPortalRoot, setSelectPortalRoot] = useState<HTMLElement | null>(null)
  const syncedNotificationSettingsRef = useRef(notificationSettings)
  const mountedRef = useMountedRef()

  if (syncedNotificationSettingsRef.current !== notificationSettings) {
    syncedNotificationSettingsRef.current = notificationSettings
    // Preserve optimistic handler writes until persisted props change; local rerenders must not overwrite them.
    notificationSettingsRef.current = notificationSettings
  }

  const setSelectPortalHost = useCallback((node: HTMLDivElement | null) => {
    // Portal inside onboarding so its overlay cannot block the menu.
    setSelectPortalRoot(node?.closest<HTMLElement>('[data-onboarding-overlay]') ?? node)
  }, [])

  const updateNotificationSettings = async (
    updates: Partial<GlobalSettings['notifications']>
  ): Promise<void> => {
    const current = notificationSettingsRef.current
    if (!current) {
      return
    }
    const nextNotifications = {
      ...current,
      ...updates
    }
    notificationSettingsRef.current = nextNotifications
    await updateSettings({
      notifications: nextNotifications
    })
  }

  const getCustomSoundVolume = (): number =>
    notificationSettingsRef.current?.customSoundVolume ?? 100

  const previewSound = async (
    customSoundId: GlobalSettings['notifications']['customSoundId']
  ): Promise<void> => {
    if (!usesCustomNotificationSound(customSoundId)) {
      return
    }
    const result = await window.api.notifications.playSound({
      force: true,
      volume: getCustomSoundVolume()
    })
    if (!result.played) {
      if (mountedRef.current) {
        toast.error(
          t(
            'auto.components.onboarding.NotificationStep.b6a994e36e',
            'Notification sound could not be played'
          )
        )
      }
    }
  }

  const handleChooseCustomSound = async (): Promise<void> => {
    setIsPickingSound(true)
    try {
      const soundPath = await window.api.shell.pickAudio()
      if (soundPath) {
        await updateNotificationSettings({ customSoundId: 'custom', customSoundPath: soundPath })
        await previewSound('custom')
      }
    } finally {
      if (mountedRef.current) {
        setIsPickingSound(false)
      }
    }
  }

  const handleSoundSelect = async (value: string): Promise<void> => {
    if (value === CHOOSE_CUSTOM_SOUND_VALUE) {
      await handleChooseCustomSound()
      return
    }
    const option = getNotificationSoundOptions(
      notificationSettingsRef.current?.customSoundPath
    ).find((candidate) => candidate.id === value)
    if (!option) {
      return
    }
    await updateNotificationSettings({ customSoundId: option.id })
    await previewSound(option.id)
  }

  const handleSendTestNotification = async (): Promise<void> => {
    if (!notificationSettings) {
      toast.error(
        t(
          'auto.components.onboarding.NotificationStep.3cd5374e22',
          'Notification settings are still loading'
        )
      )
      return
    }
    const showsMacPermissionCard = macPermissionState !== null
    const outcome = await sendNotificationSettingsTestNotification(
      notificationSettings,
      getCustomSoundVolume(),
      showsMacPermissionCard ? { suppressSystemPermissionToasts: true } : undefined
    )
    if (!mountedRef.current || !showsMacPermissionCard) {
      return
    }
    // The test outcome is fresher permission evidence than the mount-time probe.
    if (outcome === 'delivered') {
      setMacPermissionState('enabled')
    } else if (outcome === 'not-displayed') {
      setMacPermissionState('blocked')
    }
  }

  if (!notificationSettings) {
    return (
      <div className="rounded-xl border border-border bg-muted/20 px-5 py-4 text-sm text-muted-foreground">
        {t(
          'auto.components.onboarding.NotificationStep.e52aacf380',
          'Loading notification settings…'
        )}
      </div>
    )
  }

  const customPath = notificationSettings.customSoundPath
  const selectedSoundId = notificationSettings.customSoundId
  const soundOptions = getNotificationSoundOptions(customPath)

  return (
    <div ref={setSelectPortalHost} className="space-y-6">
      <MacNotificationPermissionCard state={macPermissionState} />

      <section className="space-y-3">
        <div className="space-y-1">
          <h2 id={soundLabelId} className="text-sm font-semibold text-foreground">
            {t('auto.components.onboarding.NotificationStep.0af746e41f', 'Choose a sound')}
          </h2>
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            {t(
              'auto.components.onboarding.NotificationStep.0fe570690c',
              'Pick the alert Quibo plays after a desktop notification is delivered.'
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Select
            value={selectedSoundId}
            disabled={isPickingSound}
            onValueChange={(value) => void handleSoundSelect(value)}
          >
            <SelectTrigger className="w-56 max-w-full" size="sm" aria-labelledby={soundLabelId}>
              <SelectValue
                placeholder={t(
                  'auto.components.onboarding.NotificationStep.dc897423e1',
                  'Choose notification sound'
                )}
              />
            </SelectTrigger>
            <SelectContent
              portalContainer={selectPortalRoot}
              align="start"
              className="w-[--radix-select-trigger-width]"
            >
              {soundOptions.map((option) => {
                const OptionIcon = option.icon
                return (
                  <SelectItem key={option.id} value={option.id}>
                    <OptionIcon className="size-4" />
                    <span className="truncate">{option.title}</span>
                  </SelectItem>
                )
              })}
              <SelectSeparator />
              <SelectItem value={CHOOSE_CUSTOM_SOUND_VALUE}>
                <Upload className="size-4" />
                <span>
                  {customPath
                    ? t(
                        'auto.components.onboarding.NotificationStep.ac80d97e02',
                        'Change custom file'
                      )
                    : t(
                        'auto.components.onboarding.NotificationStep.c0692baa52',
                        'Choose custom file'
                      )}
                </span>
              </SelectItem>
            </SelectContent>
          </Select>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="gap-2"
            onClick={() => void handleSendTestNotification()}
          >
            <BellRing className="size-3.5" />
            {t('auto.components.onboarding.NotificationStep.3bede04483', 'Send test notification')}
          </Button>
        </div>
      </section>
    </div>
  )
}
