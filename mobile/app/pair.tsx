import { useCallback, useEffect, useState } from 'react'
import { Linking } from 'react-native'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { Button } from '../src/ui/components/Button'
import { Spinner } from '../src/ui/components/Progress'
import { Text } from '../src/ui/components/Text'
import { View } from '../src/ui/primitives'
import { useMobileTranslation } from '../src/i18n/use-mobile-translation'
import { extractPairingCodeFromUrl } from '../src/pairing/pairing'

export default function PairRedirectScreen() {
  const t = useMobileTranslation()
  const router = useRouter()
  const params = useLocalSearchParams<{ code?: string }>()
  const [missingCode, setMissingCode] = useState(false)

  const goHome = useCallback(() => {
    router.replace('/')
  }, [router])

  useEffect(() => {
    let disposed = false

    async function redirectToConfirm() {
      const codeParam = Array.isArray(params.code) ? params.code[0] : params.code
      if (codeParam) {
        router.replace({ pathname: '/pair-confirm', params: { code: codeParam } })
        return
      }

      const initialUrl = await Linking.getInitialURL().catch(() => null)
      const code = initialUrl ? extractPairingCodeFromUrl(initialUrl) : null
      if (disposed) {
        return
      }
      if (code) {
        router.replace({ pathname: '/pair-confirm', params: { code } })
        return
      }
      setMissingCode(true)
    }

    void redirectToConfirm()
    return () => {
      disposed = true
    }
  }, [params.code, router])

  return (
    <View className="flex-1 items-center justify-center bg-background p-4">
      {missingCode ? (
        <>
          <Text tone="danger" className="mb-6 text-center">
            {t('app.pair.missingCode', 'Missing pairing code')}
          </Text>
          <Button label={t('app.pair.backToHome', 'Back to home')} onPress={goHome} />
        </>
      ) : (
        <Spinner />
      )}
    </View>
  )
}
