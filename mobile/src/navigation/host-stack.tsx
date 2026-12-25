import { memo } from 'react'
import { Stack } from 'expo-router'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { HOST_STACK_SCREENS, type HostStackAnimation } from './host-stack-screens'
import { HOST_SESSION_ROUTE } from './host-stack-navigation'
import { useBelowTopBarGestureResponseDistance } from './below-top-bar-gesture-response-distance'

export const HostStack = memo(function HostStack({ animation }: { animation: HostStackAnimation }) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const belowTopBar = useBelowTopBarGestureResponseDistance()
  return (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: colors.bgBase },
        // Swap tablet detail panes instantly so slides cannot reveal the outgoing pane’s underlying screen; phones retain native slides.
        animation
      }}
    >
      {HOST_STACK_SCREENS.map(({ name, title }) => (
        <Stack.Screen
          key={name}
          name={name}
          options={{
            title: title(t),
            ...(name === HOST_SESSION_ROUTE && { gestureResponseDistance: belowTopBar })
          }}
        />
      ))}
    </Stack>
  )
})
