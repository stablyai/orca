import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export function getSetAsideButtonLabel(t: Translate = translate): string {
  return t('sidebar.wslHosts.setAside.button', 'Set aside old server files…')
}

/** Names the distro, since several hosts may offer the same button. */
export function getSetAsideAccessibleLabel(distro: string, t: Translate = translate): string {
  return t(
    'sidebar.wslHosts.setAside.accessibleLabel',
    'Set aside old server files in {{distro}}…',
    { distro }
  )
}

export function getSetAsideNeededLabel(distro: string, t: Translate = translate): string {
  return t(
    'sidebar.wslHosts.setAside.needed',
    'Orca can’t tell whether an earlier server in {{distro}} has stopped.',
    { distro }
  )
}
