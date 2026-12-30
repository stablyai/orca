import { useRouter } from 'expo-router'
import { ConfirmModal } from '../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { skipTailscaleSetup } from './tailscale'
import { useTailscale } from './use-tailscale'

export function TailscaleSetupPrompt() {
  const t = useMobileTranslation()
  const router = useRouter()
  const { mode } = useTailscale()
  if (mode !== 'ask') {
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
      onConfirm={() => router.push('/tailscale')}
    />
  )
}
