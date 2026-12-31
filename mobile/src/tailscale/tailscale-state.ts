import type { Translate } from '../i18n/mobile-i18n'

export const TAILSCALE_STATES = [
  'off',
  'connecting',
  'connected',
  'disconnecting',
  'login',
  'approval',
  'error'
] as const
export type TailscaleState = (typeof TAILSCALE_STATES)[number]

export function tailscaleLabel(state: TailscaleState, t: Translate) {
  switch (state) {
    case 'connected':
      return t('tailscale.connected', 'Connected')
    case 'connecting':
      return t('tailscale.connecting', 'Connecting…')
    case 'disconnecting':
      return t('tailscale.disconnecting', 'Disconnecting…')
    case 'login':
      return t('tailscale.login', 'Sign-in required')
    case 'approval':
      return t('tailscale.approval', 'Waiting for device approval')
    case 'error':
      return t('tailscale.error', 'Needs attention')
    case 'off':
      return t('tailscale.off', 'Off')
  }
}
