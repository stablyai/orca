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

export function wslBridgeRemovalMoveStep(
  { distro, projects }: { distro: string; projects: number },
  t: Translate
): string {
  return projects === 1
    ? t(
        'wslMove.removalNotice.moveOne',
        'Move the project to the {{distro}} host to keep using it in Orca.',
        { distro }
      )
    : t(
        'wslMove.removalNotice.moveMany',
        'Move the projects to the {{distro}} host to keep using them in Orca.',
        { distro }
      )
}

export function wslBridgeRemovalTurnOnStep(
  { distro, projects }: { distro: string; projects: number },
  t: Translate
): string {
  return projects === 1
    ? t(
        'wslMove.removalNotice.turnOnThenMoveOne',
        'Turn on WSL hosts, then move the project to the {{distro}} host.',
        { distro }
      )
    : t(
        'wslMove.removalNotice.turnOnThenMoveMany',
        'Turn on WSL hosts, then move the projects to the {{distro}} host.',
        { distro }
      )
}
