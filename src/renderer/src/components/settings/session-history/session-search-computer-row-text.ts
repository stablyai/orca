import type { AiVaultSearchStatus } from '#shared/ai-vault/search/ai-vault-search-types'
import type { Translate } from '@/i18n/use-translate'
import {
  isSessionSearchUnavailable,
  sessionSearchCheckingMessage,
  sessionSearchReadErrorMessage,
  sessionSearchStatusDetails,
  sessionSearchStatusMessage
} from '../../session-search/session-search-status'

export type SessionSearchComputerRowText = {
  /** Shown in the row, only when something needs saying. */
  status?: string
  /** The status passes by itself, so it is cut short rather than adding a line. */
  passing?: boolean
  /** Shown while the name is hovered or focused. */
  details?: readonly string[]
}

export function sessionSearchSaveErrorMessage(t: Translate): string {
  return t('sessionHistory.settings.saveError', 'Could not save. Try again.')
}

/** The line and hover text of a computer whose search is on, or whose answer is still awaited. */
export function sessionSearchComputerRowText(
  read: { status: AiVaultSearchStatus | null; failed: boolean },
  t: Translate,
  intlLocale: string
): SessionSearchComputerRowText {
  if (read.failed) {
    return { status: sessionSearchReadErrorMessage(t) }
  }
  if (!read.status) {
    return { status: sessionSearchCheckingMessage(t), passing: true }
  }
  const message = sessionSearchStatusMessage(read.status, t, intlLocale)
  const details = sessionSearchStatusDetails(read.status, t)
  return isSessionSearchUnavailable(read.status)
    ? { status: message, details }
    : { details: [message, ...details] }
}
