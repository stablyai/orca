import { MessageSquare } from 'lucide-react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { MobileOnboardingStep } from './mobile-onboarding-plan'
import { NotificationOnboardingPreview } from './NotificationOnboardingPreview'
import { Button } from '../ui/components/Button'
import { Text } from '../ui/components/Text'
import { Icon } from '../ui/icon'
import { cn, ScrollView, View } from '../ui/primitives'
import { useUiColors } from '../ui/theme/use-ui-colors'
import type { MobileSessionView } from '../storage/session-view-preferences'

export type NotificationOnboardingChoice = 'enable' | 'skip'
export type MobileOnboardingBusyChoice = MobileSessionView | NotificationOnboardingChoice | null

type Props = {
  step: MobileOnboardingStep
  width: number
  active: boolean
  busyChoice: MobileOnboardingBusyChoice
  error: string | null
  onSessionChoice: (view: MobileSessionView) => void
  onNotificationChoice: (choice: NotificationOnboardingChoice) => void
}

export function MobileOnboardingPage({
  step,
  width,
  active,
  busyChoice,
  error,
  onSessionChoice,
  onNotificationChoice
}: Props) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const busy = busyChoice !== null
  const isSessionView = step === 'session-view'

  return (
    <ScrollView
      className="h-full"
      style={{ width }}
      // Scrolls in landscape or at large text sizes, because Back and swipe-to-skip are disabled.
      contentContainerClassName="grow px-4"
      showsVerticalScrollIndicator={false}
      accessibilityElementsHidden={!active}
      importantForAccessibility={active ? 'auto' : 'no-hide-descendants'}
    >
      <View
        className={cn(
          'grow items-center pb-3',
          isSessionView ? 'justify-center pt-4' : 'justify-start pt-6'
        )}
      >
        {isSessionView ? (
          <View className="mb-6 size-16 items-center justify-center rounded-md bg-fill">
            <Icon icon={MessageSquare} size={32} color={colors.foreground} />
          </View>
        ) : (
          <NotificationOnboardingPreview active={active} />
        )}
        <Text variant="display" className="max-w-[420px] text-center">
          {isSessionView
            ? t('onboarding.onboardingPage.sessionViewTitle', 'How should sessions open?')
            : t(
                'onboarding.onboardingPage.notificationsTitle',
                'Don’t miss when an agent needs you'
              )}
        </Text>
        <Text tone="muted" className="mt-3 max-w-[420px] text-center">
          {isSessionView
            ? t(
                'onboarding.onboardingPage.sessionViewLine',
                'You can change this any time in Settings → Chat.'
              )
            : t(
                'onboarding.onboardingPage.notificationsLine',
                'Orca’s push service tells this phone when an agent finishes or needs you while your computer is idle.'
              )}
        </Text>
      </View>

      <View className="w-full max-w-[420px] gap-2 self-center pb-4">
        {error ? (
          <Text variant="footnote" tone="danger" accessibilityRole="alert" className="text-center">
            {error}
          </Text>
        ) : null}
        {isSessionView ? (
          <SessionViewChoices busyChoice={busyChoice} disabled={busy} onChoice={onSessionChoice} />
        ) : (
          <NotificationChoices
            busyChoice={busyChoice}
            disabled={busy}
            onChoice={onNotificationChoice}
          />
        )}
      </View>
    </ScrollView>
  )
}

function SessionViewChoices({
  busyChoice,
  disabled,
  onChoice
}: {
  busyChoice: MobileOnboardingBusyChoice
  disabled: boolean
  onChoice: (view: MobileSessionView) => void
}) {
  const t = useMobileTranslation()
  return (
    <>
      <Button
        size="lg"
        label={t('onboarding.onboardingPage.useChatUi', 'Use chat')}
        loading={busyChoice === 'chat'}
        disabled={disabled}
        onPress={() => onChoice('chat')}
      />
      <Button
        size="lg"
        variant="secondary"
        label={t('onboarding.onboardingPage.keepTerminal', 'Keep terminal')}
        accessibilityLabel={t(
          'onboarding.onboardingPage.openInTerminal',
          'Open sessions in the terminal'
        )}
        loading={busyChoice === 'terminal'}
        disabled={disabled}
        onPress={() => onChoice('terminal')}
      />
    </>
  )
}

function NotificationChoices({
  busyChoice,
  disabled,
  onChoice
}: {
  busyChoice: MobileOnboardingBusyChoice
  disabled: boolean
  onChoice: (choice: NotificationOnboardingChoice) => void
}) {
  const t = useMobileTranslation()
  return (
    <>
      <Button
        size="lg"
        label={t('onboarding.onboardingPage.enableNotifications', 'Enable notifications')}
        loading={busyChoice === 'enable'}
        disabled={disabled}
        onPress={() => onChoice('enable')}
      />
      <Button
        size="lg"
        variant="secondary"
        label={t('onboarding.onboardingPage.notNow', 'Not now')}
        accessibilityLabel={t(
          'onboarding.onboardingPage.skipNotifications',
          'Skip notifications for now'
        )}
        loading={busyChoice === 'skip'}
        disabled={disabled}
        onPress={() => onChoice('skip')}
      />
    </>
  )
}
