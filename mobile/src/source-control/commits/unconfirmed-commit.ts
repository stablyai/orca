import { translate } from '../../i18n/mobile-i18n'
import { isLogicalClientCutoverError } from '../../transport/connection/logical-client-cutover-error'
import { isRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import type { MobileGitHistoryItem } from '../history/git-history-reply-schema'

// What git status reports as HEAD before a branch's first commit.
const UNBORN_HEAD = '(initial)'

/** The reply was lost, so the commit may have landed, failed, or still be running its hooks. */
export class UnconfirmedCommitError extends Error {
  constructor() {
    super(unconfirmedCommitText())
  }
}

export function unconfirmedCommitText(): string {
  return translate(
    'sourceControl.commitRunners.unconfirmed',
    "Couldn't confirm the commit. Check Commits before trying again."
  )
}

export function isCommitReplyLost(error: unknown): boolean {
  return isRpcDeliveryUnknown(error) || isLogicalClientCutoverError(error)
}

/** One string, so it fits a draft field: the HEAD the commit was sent on, then its message. */
export function sentCommitMark(head: string, message: string): string {
  return `${head}\n${message}`
}

export function readSentCommitMark(mark: string): { head: string; message: string } {
  const end = mark.indexOf('\n')
  return { head: mark.slice(0, end), message: mark.slice(end + 1) }
}

const oneLine = (text: string) => text.trim().split(/\s+/).join(' ')

/** Whether a commit above the sent HEAD holds the message; hooks may add a prefix or trailers. */
export function sentCommitLanded(mark: string, history: readonly MobileGitHistoryItem[]): boolean {
  const { head, message } = readSentCommitMark(mark)
  const end = head === UNBORN_HEAD ? history.length : history.findIndex((item) => item.id === head)
  return (
    end > 0 &&
    history
      .slice(0, end)
      .some((item) => oneLine(item.message ?? item.subject ?? '').includes(oneLine(message)))
  )
}
