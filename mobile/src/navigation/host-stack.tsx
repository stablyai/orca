import { memo } from 'react'
import { Stack } from 'expo-router'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { screenSideAreaLayout } from '../layout/screen-side-area'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { HOST_STACK_SCREENS, type HostStackAnimation } from './host-stack-screens'

export const HostStack = memo(function HostStack({ animation }: { animation: HostStackAnimation }) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  return (
    <Stack
      screenLayout={screenSideAreaLayout}
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: colors.bgBase },
        // iOS 26 also goes back from a swipe mid-screen, which left chats by accident. The edge swipe stays.
        fullScreenGestureEnabled: false,
        // Swap tablet detail panes instantly so slides cannot reveal the outgoing pane’s underlying screen; phones retain native slides.
        animation
      }}
    >
      {HOST_STACK_SCREENS.map(({ name, title }) => (
        <Stack.Screen key={name} name={name} options={{ title: title(t) }} />
      ))}
    </Stack>
  )
})
