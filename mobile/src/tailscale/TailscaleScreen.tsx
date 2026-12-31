import { useState } from 'react'
import { useRouter } from 'expo-router'
import { openBrowserAsync } from 'expo-web-browser'
import { ListRow } from '../components/list/ListGroup'
import { ConfirmModal } from '../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SettingsNote, SettingsScreen, SettingsSection } from '../settings/settings-screen-frame'
import {
  canChooseSystemRoutes,
  connectTailscale,
  disconnectTailscale,
  hasTailscale
} from './tailscale'
import { TailscaleComputerRoutes } from './TailscaleComputerRoutes'
import { tailscaleLabel } from './tailscale-state'
import { useTailscale } from './use-tailscale'

export default function TailscaleScreen() {
  const t = useMobileTranslation()
  const router = useRouter()
  const { mode, state, ip, busy, failedAction } = useTailscale()
  const [forget, setForget] = useState(false)
  const title = t('tailscale.title', 'Tailscale')
  const remove = t('tailscale.forget', 'Forget this device')
  const connected = state === 'connected'
  const forgetting = mode === 'forgetting'
  const pauseFailed = failedAction === 'stop'
  const enabled = mode === 'on' || mode === 'pending'
  if (!hasTailscale()) {
    return (
      <SettingsScreen title={title} onBack={() => router.back()}>
        <SettingsNote>
          {t('tailscale.unsupported', 'Update Orca to use built-in Tailscale.')}
        </SettingsNote>
      </SettingsScreen>
    )
  }
  return (
    <SettingsScreen
      title={title}
      onBack={() => router.back()}
      overlays={
        <ConfirmModal
          visible={forget}
          title={remove}
          message={t(
            'tailscale.forgetMessage',
            'Remove Orca’s Tailscale identity from this phone? Your paired computers will stay saved. You may also need to remove orca-mobile in the Tailscale admin console.'
          )}
          destructive
          confirmLabel={remove}
          onCancel={() => setForget(false)}
          onConfirm={() => void disconnectTailscale(true)}
        />
      }
    >
      <SettingsSection
        first
        footer={t(
          'tailscale.scope',
          'Orca joins your tailnet as orca-mobile. Only connections to computers on your tailnet use it. Other apps and your phone’s VPN stay unchanged.'
        )}
      >
        <ListRow title={tailscaleLabel(state, t)} subtitle={ip} subtitleMono accessible wrapTitle />
        {forgetting ? (
          <ListRow
            destructive
            busy={busy}
            title={remove}
            onPress={() => void disconnectTailscale(true)}
          />
        ) : state === 'off' || state === 'login' || state === 'error' ? (
          <ListRow
            accent
            title={
              state === 'error'
                ? t('tailscale.retry', 'Try again')
                : mode === 'paused'
                  ? t('tailscale.reconnect', 'Reconnect')
                  : t('tailscale.signIn', 'Sign in to Tailscale')
            }
            onPress={() => void connectTailscale(openBrowserAsync)}
          />
        ) : null}
        {enabled ? (
          <ListRow
            title={
              pauseFailed
                ? t('tailscale.retryDisconnect', 'Retry disconnect')
                : t('tailscale.disconnect', 'Disconnect')
            }
            busy={state === 'disconnecting'}
            subtitle={t('tailscale.pauseHint', 'Stop automatic connections until you reconnect.')}
            onPress={() => void disconnectTailscale(false)}
          />
        ) : null}
      </SettingsSection>
      {mode === 'unavailable' && !failedAction ? (
        <SettingsNote error>
          {t(
            'tailscale.modeUnavailable',
            'Couldn’t read Tailscale settings. Direct connections to Tailscale addresses are paused.'
          )}
        </SettingsNote>
      ) : state === 'error' || failedAction ? (
        <SettingsNote error>
          {pauseFailed
            ? t(
                'tailscale.pauseFailed',
                'Couldn’t save the pause. Tailscale is still enabled. Try disconnecting again.'
              )
            : forgetting || failedAction === 'forget'
              ? t(
                  'tailscale.forgetFailed',
                  'Couldn’t remove the Tailscale identity. Try forgetting this device again.'
                )
              : t(
                  'tailscale.failed',
                  'Couldn’t update the Tailscale connection. Check your network and try again.'
                )}
        </SettingsNote>
      ) : null}
      {state === 'approval' ? (
        <SettingsNote alert>
          {t('tailscale.approve', 'Ask your tailnet administrator to approve orca-mobile.')}
        </SettingsNote>
      ) : null}
      {state === 'login' ? (
        <SettingsNote alert>
          {t('tailscale.finish', 'Finish signing in with Tailscale, then return to Orca.')}
        </SettingsNote>
      ) : null}
      {connected ? (
        <SettingsSection
          title={t('tailscale.computers', 'Computers')}
          footer={t('tailscale.automatic', 'Orca reconnects automatically when you open the app.')}
        >
          <ListRow
            title={t('account.start.scan', 'Scan QR code')}
            subtitle={t(
              'tailscale.pair',
              'On your computer, choose its Tailscale address under Settings → Mobile. Already paired with that address? You’re ready.'
            )}
            subtitleLines={6}
            navigates
            onPress={() => router.push('/pair-scan')}
          />
        </SettingsSection>
      ) : mode !== 'unavailable' && !forgetting ? (
        <SettingsNote>
          {t(
            'tailscale.sameNetwork',
            'Sign in to the same tailnet as your computer. You’ll still pair with the QR code in Orca on your computer.'
          )}
        </SettingsNote>
      ) : null}
      {mode === 'on' && canChooseSystemRoutes() ? <TailscaleComputerRoutes /> : null}
      {enabled || mode === 'paused' || mode === 'unavailable' ? (
        <SettingsSection>
          <ListRow title={remove} destructive disabled={busy} onPress={() => setForget(true)} />
        </SettingsSection>
      ) : null}
    </SettingsScreen>
  )
}
