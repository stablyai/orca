import { translate } from '@/i18n/i18n'
import { uiNumberFormat } from '@/i18n/ui-intl-formatters'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type { CreateSparseCheckoutRequest } from '#shared/worktree/create-types'

/** `again`: an earlier attempt at the same worktree timed out too. */
export type WorktreeCreateTimeout = { seconds: number; again: boolean }

// Hosts of every version send this sentence and nothing structured; see worktreeAddTimeoutMessage in main.
const TIMEOUT_MESSAGE =
  /^Creating the worktree took longer than (\d+) seconds, so Orca stopped Git\./
const MAX_LIMIT_SECONDS = 30 * 60

const DURATION_FORMATS = {
  long: {
    minute: { style: 'unit', unit: 'minute', unitDisplay: 'long' },
    second: { style: 'unit', unit: 'second', unitDisplay: 'long' }
  },
  short: {
    minute: { style: 'unit', unit: 'minute', unitDisplay: 'short' },
    second: { style: 'unit', unit: 'second', unitDisplay: 'short' }
  }
} as const

export function readWorktreeCreateTimeoutSeconds(error: unknown): number | null {
  const match = TIMEOUT_MESSAGE.exec(readIpcErrorDetail(error) ?? '')
  return match ? Number(match[1]) : null
}

function formatLimit(seconds: number, display: 'long' | 'short'): string {
  const formats = DURATION_FORMATS[display]
  return seconds % 60 === 0
    ? uiNumberFormat(formats.minute).format(seconds / 60)
    : uiNumberFormat(formats.second).format(seconds)
}

export function worktreeCreateTimeoutReason({ seconds, again }: WorktreeCreateTimeout): string {
  const duration = formatLimit(seconds, 'long')
  return again
    ? translate(
        'components.workspace.creation.timeout.reasonAgain',
        'Git still didn’t finish in {{duration}}.',
        { duration }
      )
    : translate(
        'components.workspace.creation.timeout.reason',
        'Git didn’t finish setup in {{duration}}.',
        { duration }
      )
}

/** For the sidebar row, where the sentence would be cut off. */
export function worktreeCreateTimeoutShortLabel({ seconds }: WorktreeCreateTimeout): string {
  return translate('components.workspace.creation.timeout.short', 'Timed out after {{duration}}', {
    duration: formatLimit(seconds, 'short')
  })
}

/** The same request would only run into the same limit again. */
export function shouldOfferFolders({ seconds, again }: WorktreeCreateTimeout): boolean {
  return again || seconds >= MAX_LIMIT_SECONDS
}

export function chooseFoldersLabel(again = false, sparse?: CreateSparseCheckoutRequest): string {
  // With folders already chosen, Git timed out before copying any, so fewer would not help.
  return again && sparse
    ? translate('components.workspace.creation.timeout.edit', 'Edit')
    : translate('components.workspace.creation.timeout.chooseFolders', 'Choose folders')
}
