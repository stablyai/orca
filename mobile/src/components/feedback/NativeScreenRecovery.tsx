import { useEffect, useRef } from 'react'
import { CircleAlert } from 'lucide-react-native'
import { useRouter, useSegments, type ErrorBoundaryProps } from 'expo-router'
import { discardInitialLaunchIntent } from '../../navigation/initial-launch-intent'
import { recordNativeRenderError } from '../../diagnostics/native-render-log'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { EmptyState } from '../../ui/components/EmptyState'
import { View } from '../../ui/primitives'

export function NativeScreenRecovery({ error, retry }: ErrorBoundaryProps) {
  const t = useMobileTranslation()
  const router = useRouter()
  const route = useRef(useSegments().join('/'))

  useEffect(() => {
    recordNativeRenderError(error, route.current)
  }, [error])

  return (
    <View className="flex-1 bg-background">
      <EmptyState
        icon={CircleAlert}
        title={t('components.nativeScreenRecovery.title', 'Something went wrong')}
        action={{
          label: t('components.nativeScreenRecovery.tryAgain', 'Try again'),
          onPress: () => void retry()
        }}
        link={{
          label: t('components.nativeScreenRecovery.home', 'Home'),
          onPress: () => {
            discardInitialLaunchIntent()
            router.replace('/')
          }
        }}
      />
    </View>
  )
}
