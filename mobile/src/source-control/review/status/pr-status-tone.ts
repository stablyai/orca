import type { StatusTone } from '../../../ui/components/Badge'
import type { TextTone } from '../../../ui/components/Text'
import type { UiColorName } from '../../../ui/theme/tokens'
import type { GitFileStatus as MobileGitFileStatus } from '../../../../../src/shared/git/status/git-status-types'

// Paper's Badge tones for review state: merged success, open brand, draft info, closed danger.
export function prStateTone(state: string): StatusTone {
  switch (state.toLowerCase()) {
    case 'merged':
      return 'success'
    case 'open':
      return 'brand'
    case 'draft':
      return 'info'
    case 'closed':
      return 'danger'
    default:
      return 'neutral'
  }
}

export type CheckTone = 'success' | 'warning' | 'danger' | 'neutral'

// Passing success, running warning, failing danger; skipped and cancelled stay grey.
export function checkOutcomeTone(outcome: string): CheckTone {
  switch (outcome) {
    case 'success':
      return 'success'
    case 'pending':
      return 'warning'
    case 'failure':
      return 'danger'
    default:
      return 'neutral'
  }
}

const TONE_TEXT: Record<CheckTone | 'brand' | 'info', TextTone> = {
  success: 'success',
  warning: 'warning',
  danger: 'danger',
  neutral: 'muted',
  brand: 'brand',
  info: 'info'
}

const TONE_COLOR: Record<CheckTone | 'brand' | 'info', UiColorName> = {
  success: 'successText',
  warning: 'warningText',
  danger: 'dangerText',
  neutral: 'mutedForeground',
  brand: 'brandText',
  info: 'infoText'
}

// The quiet *-text colour for a tone: Text tone, or the colour name for an icon.
export function toneTextTone(tone: CheckTone | 'brand' | 'info'): TextTone {
  return TONE_TEXT[tone]
}

export function toneColorName(tone: CheckTone | 'brand' | 'info'): UiColorName {
  return TONE_COLOR[tone]
}

// A changed file's status letter: added green, deleted red, renamed brand, untracked amber.
export function gitFileStatusTone(status: MobileGitFileStatus): CheckTone | 'brand' {
  switch (status) {
    case 'added':
    case 'copied':
      return 'success'
    case 'deleted':
      return 'danger'
    case 'renamed':
      return 'brand'
    case 'untracked':
      return 'warning'
    case 'modified':
      return 'neutral'
  }
}
