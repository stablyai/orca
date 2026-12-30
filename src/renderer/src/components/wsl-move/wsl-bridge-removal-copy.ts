/** Why projects opened from Windows should move: the removal notice and a repeated move prompt say the same. */
import type { Translate } from '@/i18n/use-translate'

export function wslBridgeRemovalWhy(bridgeOffline: boolean, t: Translate): string {
  return bridgeOffline
    ? t(
        'wslMove.offline.noLongerOpens',
        'Orca no longer opens WSL projects from Windows. Your files stay where they are.'
      )
    : t(
        'wslMove.removalNotice.why',
        'A future update stops opening WSL projects from Windows. Your files stay where they are.'
      )
}

export function wslBridgeRemovalMoveStep(distro: string, t: Translate): string {
  return t(
    'wslMove.removalNotice.declined',
    'Move them to the {{distro}} host to keep using them in Orca.',
    { distro }
  )
}
