import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type { Translate } from '@/i18n/use-translate'
import type { CreateSparseCheckoutRequest } from '#shared/worktree/create-types'

export type WorktreeCreateTimeout = {
  /** The limit Git ran into, which the host can raise. */
  seconds: number
  /** An earlier attempt at the same worktree timed out too. */
  again: boolean
}

// Hosts of every version send this sentence and nothing structured; see worktreeAddTimeoutMessage in main.
const TIMEOUT_MESSAGE =
  /^Creating the worktree took longer than (\d+) seconds, so Orca stopped Git\./
const MAX_LIMIT_SECONDS = 30 * 60

export function readWorktreeCreateTimeoutSeconds(error: unknown): number | null {
  const match = TIMEOUT_MESSAGE.exec(readIpcErrorDetail(error) ?? '')
  return match ? Number(match[1]) : null
}

export function worktreeCreateTimeoutReason(
  { seconds, again }: WorktreeCreateTimeout,
  t: Translate = translate
): string {
  if (seconds % 60 !== 0) {
    return again
      ? t(
          'components.workspace.creation.timeout.againSeconds',
          'Git still didn’t finish in {{seconds}} seconds.',
          { seconds }
        )
      : t(
          'components.workspace.creation.timeout.seconds',
          'Git didn’t finish setup in {{seconds}} seconds.',
          { seconds }
        )
  }
  const minutes = seconds / 60
  return again
    ? t(
        'components.workspace.creation.timeout.againMinutes',
        'Git still didn’t finish in {{minutes}} minutes.',
        { minutes }
      )
    : t(
        'components.workspace.creation.timeout.minutes',
        'Git didn’t finish setup in {{minutes}} minutes.',
        { minutes }
      )
}

/** For the sidebar row, where the sentence would be cut off. */
export function worktreeCreateTimeoutShortLabel(
  { seconds }: WorktreeCreateTimeout,
  t: Translate = translate
): string {
  return seconds % 60 === 0
    ? t('components.workspace.creation.timeout.shortMinutes', 'Timed out after {{minutes}} min', {
        minutes: seconds / 60
      })
    : t('components.workspace.creation.timeout.shortSeconds', 'Timed out after {{seconds}} s', {
        seconds
      })
}

/** The same request would only run into the same limit again. */
export function shouldOfferFolders({ seconds, again }: WorktreeCreateTimeout): boolean {
  return again || seconds >= MAX_LIMIT_SECONDS
}

export function chooseFoldersLabel(
  timeout: WorktreeCreateTimeout,
  sparseCheckout: CreateSparseCheckoutRequest | undefined,
  t: Translate = translate
): string {
  // With folders already chosen, Git timed out before copying any, so fewer would not help.
  return sparseCheckout && timeout.again
    ? t('components.workspace.creation.timeout.edit', 'Edit')
    : t('components.workspace.creation.timeout.chooseFolders', 'Choose folders')
}
