/** Why a distro's move stopped trying on its own, and what gets past it. */
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { WslMoveOrchestratorParkReason } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'

/** Short and calm: these wait for the user, and nothing was lost. */
export function wslMovePausedReason(
  reason:
    | 'export-incomplete'
    | 'manifest-too-large'
    | 'host-update-required'
    | 'attempts-exhausted',
  t: Translate = translate
): string {
  switch (reason) {
    case 'export-incomplete':
      return t(
        'wslMove.orchestrator.pausedReason.exportIncomplete',
        "some saved state can't be carried over yet"
      )
    case 'manifest-too-large':
      return t(
        'wslMove.orchestrator.pausedReason.manifestTooLarge',
        'there is more saved state than one move can carry'
      )
    case 'host-update-required':
      return t('wslMove.orchestrator.pausedReason.hostUpdate', 'the host needs an update first')
    case 'attempts-exhausted':
      return t(
        'wslMove.orchestrator.pausedReason.attemptsExhausted',
        "it didn't complete after several tries"
      )
  }
}

/** Check again repeats these two as they are; only moving fewer or other projects gets past them. */
export function wslMovePausedNextStep(
  reason: WslMoveOrchestratorParkReason,
  distro: string,
  t: Translate
): string[] {
  switch (reason) {
    case 'export-incomplete':
      return [
        t(
          'wslMove.orchestrator.pausedStep.exportIncomplete',
          "To see what keeps them here, choose Move projects from this distro in the {{distro}} host's menu in Settings.",
          { distro }
        )
      ]
    case 'manifest-too-large':
      return [
        t(
          'wslMove.orchestrator.pausedStep.manifestTooLarge',
          "Close tabs you don't need, or move fewer projects at a time: choose Move projects from this distro in the {{distro}} host's menu in Settings.",
          { distro }
        )
      ]
    default:
      return []
  }
}
