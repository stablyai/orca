import * as Notifications from 'expo-notifications'
import { ArrowLeft, CircleCheck, Download, ExternalLink } from 'lucide-react-native'
import { useEffect, useState } from 'react'
import { StyleSheet } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { NumberedStepsPanel, type NumberedStep } from '../components/list/NumberedStepsPanel'
import { OrcaLogo } from '../components/icons/OrcaLogo'
import type { Translate } from '../i18n/mobile-i18n'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useResponsiveLayout } from '../layout/responsive-layout'
import { useBackClaim } from '../navigation/use-back-claim'
import { openExternalLink } from '../platform/external-links/external-link'
import { Button } from '../ui/components/Button'
import { IconButton } from '../ui/components/IconButton'
import { Text } from '../ui/components/Text'
import { Icon } from '../ui/icon'
import { cn, ScrollView, View } from '../ui/primitives'
import { useUiColors } from '../ui/theme/use-ui-colors'
import {
  keepRetiredApp,
  openDownloadFromPlayScreen,
  returnToPlayScreen,
  skipAppMoveForNotification,
  startAppMoveGate,
  useAppMoveState,
  type AppMoveScreen as Screen
} from './app-move-gate'
import { NEW_APP_PLAY_URL, openNewAppDownload } from './new-app-download'

function moveSteps(t: Translate, screen: Screen): NumberedStep[] {
  const first =
    screen === 'play'
      ? {
          id: 'install',
          title: t('appMove.play.installTitle', 'Install Orca from Google Play'),
          desc: t('appMove.play.installDescription', 'You can do this now, wherever you are.')
        }
      : {
          id: 'install',
          title: t('appMove.download.installTitle', 'Download the new app'),
          desc: t(
            'appMove.download.installDescription',
            'If your phone asks, allow your browser to install apps.'
          )
        }
  return [
    first,
    {
      id: 'pair',
      title: t('appMove.pairTitle', 'Pair it with your computer'),
      desc: t(
        'appMove.pairDescription',
        'In Orca on your computer, go to Settings → Mobile and scan the code.'
      )
    },
    {
      id: 'delete',
      title: t('appMove.deleteTitle', 'Delete this app'),
      desc: t(
        'appMove.deleteDescription',
        'Once the new app shows your agents. Until then, keep using this one.'
      )
    }
  ]
}

function readLaunchedFromNotification(): boolean {
  try {
    return Boolean(Notifications.getLastNotificationResponse())
  } catch {
    return false
  }
}

/** Full-screen, blocking move guide for the retired GitHub Android app; Back never dismisses it. */
export function AppMoveScreen() {
  const t = useMobileTranslation()
  const colors = useUiColors()
  const insets = useSafeAreaInsets()
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const { screen, cameFromPlay } = useAppMoveState()
  const [downloading, setDownloading] = useState(false)
  const [viewportHeight, setViewportHeight] = useState(0)
  const [contentHeight, setContentHeight] = useState(0)
  useEffect(() => {
    // Runs before the root layout's tap handler clears the launch response.
    startAppMoveGate(readLaunchedFromNotification())
    const subscription = Notifications.addNotificationResponseReceivedListener(
      skipAppMoveForNotification
    )
    return () => subscription.remove()
  }, [])
  useBackClaim(
    screen === null
      ? null
      : () => {
          if (cameFromPlay) {
            returnToPlayScreen()
          }
          return true
        }
  )
  if (screen === null) {
    return null
  }

  const download = () => {
    setDownloading(true)
    void openNewAppDownload().finally(() => setDownloading(false))
  }
  const play = screen === 'play'
  const column = isWideLayout && {
    maxWidth: contentMaxWidth,
    width: '100%' as const,
    alignSelf: 'center' as const
  }
  return (
    <View
      className="absolute inset-0 bg-background"
      style={{
        paddingTop: insets.top,
        paddingBottom: insets.bottom,
        paddingLeft: insets.left,
        paddingRight: insets.right
      }}
      accessibilityViewIsModal
    >
      {cameFromPlay ? (
        <View className="h-11 flex-row items-center px-1">
          <IconButton
            icon={ArrowLeft}
            accessibilityLabel={t('common.back', 'Back')}
            onPress={returnToPlayScreen}
          />
        </View>
      ) : null}
      <ScrollView
        contentContainerClassName={cn('grow justify-center px-4', !cameFromPlay && 'pt-6')}
        contentContainerStyle={column || undefined}
        onLayout={(event) => setViewportHeight(event.nativeEvent.layout.height)}
        onContentSizeChange={(_, height) => setContentHeight(height)}
      >
        <View className="mb-6 items-center px-2">
          <OrcaLogo size={44} />
          <Text variant="display" accessibilityRole="header" className="mt-5 mb-2 text-center">
            {play
              ? t('appMove.play.title', 'Orca is now on Google Play')
              : t('appMove.download.title', 'Get the new Orca app')}
          </Text>
          <Text tone="muted" className="text-center">
            {play
              ? t(
                  'appMove.play.description',
                  'This app still works, but updates now come from Google Play. Switching takes a few minutes.'
                )
              : t(
                  'appMove.download.description',
                  'This app still works, but updates and security fixes now come through the new app. Switching takes a few minutes.'
                )}
          </Text>
        </View>
        <NumberedStepsPanel steps={moveSteps(t, screen)} />
        <View className="flex-row items-start gap-2 px-1 pt-3">
          <Icon icon={CircleCheck} size={20} color={colors.successText} />
          <Text variant="subhead" tone="muted" className="min-w-0 flex-1">
            {t(
              'appMove.dataKept',
              "Your agents, chats and workspaces are saved on your computer, so you'll see them all in the new app."
            )}
          </Text>
        </View>
      </ScrollView>
      <View
        className="gap-1 border-separator px-4 pt-3 pb-4"
        style={[
          // A hairline marks that the guide scrolls on under the pinned buttons (long languages, small phones).
          contentHeight > viewportHeight && { borderTopWidth: StyleSheet.hairlineWidth },
          column
        ]}
      >
        <Button
          size="lg"
          label={
            play
              ? t('appMove.play.openGooglePlay', 'Open Google Play')
              : t('appMove.download.download', 'Download')
          }
          icon={play ? ExternalLink : Download}
          disabled={downloading}
          onPress={play ? () => openExternalLink(NEW_APP_PLAY_URL) : download}
        />
        <Button
          size="lg"
          variant="tertiary"
          label={
            play
              ? t('appMove.play.cantUseGooglePlay', "I can't use Google Play")
              : t('appMove.download.keepThisVersion', 'Keep this version')
          }
          onPress={play ? openDownloadFromPlayScreen : keepRetiredApp}
        />
        {play ? null : (
          <Text variant="footnote" tone="muted" className="text-center">
            {t(
              'appMove.download.keepThisVersionNote',
              "You'll miss security fixes. We'll remind you in a week."
            )}
          </Text>
        )}
      </View>
    </View>
  )
}
