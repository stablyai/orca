import { useEffect, useState } from 'react'
import { useRouter } from 'expo-router'
import { ConfirmModal } from '../components/sheets/ConfirmModal'
import { homeReady } from '../home/home-launch'
import { launchPlaceReady } from '../navigation/restore/launch-place-session'
import { loadMobileOnboardingSteps } from '../onboarding/mobile-onboarding-plan'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { skipTailscaleSetup } from './tailscale'
import { useTailscale } from './use-tailscale'

export function TailscaleSetupPrompt({ paired }: { paired: boolean }) {
  const t = useMobileTranslation()
  const router = useRouter()
  const { mode } = useTailscale()
  const [ready, setReady] = useState(false)
  useEffect(() => {
    if (mode !== 'ask') {
      return
    }
    let stale = false
    // Restoring a screen or starting onboarding takes precedence over optional setup.
    void (async () => {
      await launchPlaceReady()
      await homeReady()
      if (stale || (paired && (await loadMobileOnboardingSteps()).length > 0)) {
        return
      }
      if (!stale) {
        setReady(true)
      }
    })()
    return () => {
      stale = true
    }
  }, [mode, paired])
  if (mode !== 'ask' || !ready) {
    return null
  }
  return (
    <ConfirmModal
      visible
      title={t('tailscale.prompt', 'Use Tailscale in Orca?')}
      message={t(
        'tailscale.promptMessage',
        'Reach computers on your tailnet without switching your phone’s VPN. Sign in once and Orca reconnects when you open it. You can set this up later in Settings.'
      )}
      confirmLabel={t('tailscale.setup', 'Set up Tailscale')}
      cancelLabel={t('tailscale.later', 'Not now')}
      onCancel={skipTailscaleSetup}
      onConfirm={() => {
        skipTailscaleSetup()
        router.push('/tailscale')
      }}
    />
  )
}
