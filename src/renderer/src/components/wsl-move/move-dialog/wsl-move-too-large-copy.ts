/** What the dialog says when a move holds too much saved state: how much, and what helps. */
import { formatFileSize } from '#shared/text/format-bytes'
import type { WslMoveRefusal } from '#shared/wsl-move/wsl-move-driver-types'
import type { Translate } from '@/i18n/use-translate'

export function wslMoveTooLargeMessage(refusal: WslMoveRefusal, t: Translate): string {
  const { tooLarge, largestPart } = refusal
  if (!tooLarge) {
    return t(
      'wslMove.refusal.tooLarge',
      'These projects have too much saved state to move in one step. Move fewer projects at a time.'
    )
  }
  const sizes = {
    size: formatFileSize(tooLarge.bytes, 'up'),
    limit: formatFileSize(tooLarge.limitBytes, 'down')
  }
  const what =
    tooLarge.projects === undefined
      ? t(
          'wslMove.refusal.tooLargeRunHistory',
          'The automation run history of these projects is too large to move in one step ({{size}}, limit {{limit}}).',
          sizes
        )
      : t(
          'wslMove.refusal.tooLargeProjects',
          'The saved state of these {{count}} projects is too large to move in one step ({{size}}, limit {{limit}}).',
          {
            ...sizes,
            count: tooLarge.projects,
            defaultValue_one:
              'The saved state of this project is too large to move in one step ({{size}}, limit {{limit}}).'
          }
        )
  const mostly =
    largestPart === 'run_history' && tooLarge.projects !== undefined
      ? [t('wslMove.refusal.tooLargeMostlyRunHistory', 'Most of it is automation run history.')]
      : []
  return [what, ...mostly, nextStep(largestPart, t)].join(' ')
}

function nextStep(part: WslMoveRefusal['largestPart'], t: Translate): string {
  switch (part) {
    case 'run_history':
      return t(
        'wslMove.refusal.tooLargeRunHistoryStep',
        'Move fewer projects at a time, or delete automations you no longer need: their run history goes with them.'
      )
    case 'workspace_details':
      return t(
        'wslMove.refusal.tooLargeDetailsStep',
        'Most of it is workspace details, such as notes and review comments. Move fewer projects at a time, or delete workspaces you no longer need first.'
      )
    case 'tabs':
      return t(
        'wslMove.refusal.tooLargeTabsStep',
        'Move fewer projects at a time, or close unused tabs and clear old terminal history first.'
      )
    case 'other':
    case undefined:
      return t('wslMove.refusal.tooLargeStep', 'Move fewer projects at a time.')
  }
}
