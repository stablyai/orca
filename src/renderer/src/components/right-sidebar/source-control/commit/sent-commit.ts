import type { GitHistoryItem } from '../../../../../../shared/git/history/git-history-types'
import type {
  GitStatusEntry,
  GitStatusResult
} from '../../../../../../shared/git/status/git-status-types'

export type SentCommit = {
  message: string
  head: string | undefined
  /** Sent paths with the blob staged for each. */
  files: ReadonlyMap<string, string | undefined>
}

export function recordSentCommit(
  message: string,
  { head, entries }: Pick<GitStatusResult, 'head' | 'entries'>
): SentCommit {
  const staged = entries.filter((entry) => entry.area === 'staged')
  // With nothing staged, a task member commit stages every change itself.
  const sent = staged.length > 0 ? staged : entries
  return {
    message,
    head,
    files: new Map(
      sent.map((entry) => [entry.path, entry.area === 'staged' ? entry.indexOid : undefined])
    )
  }
}

/** HEAD moved and took every sent file; a reset or autostash moves it but lists them again. */
export function sentCommitIsDone(
  { head: sentHead, files }: SentCommit,
  head: string | undefined,
  entries: readonly GitStatusEntry[]
): boolean {
  return (
    !!sentHead &&
    !!head &&
    head !== sentHead &&
    entries.every(
      (entry) =>
        entry.area !== 'staged' &&
        (!files.has(entry.path) || (!!entry.indexOid && entry.indexOid === files.get(entry.path)))
    )
  )
}

const oneLine = (text: string): string => text.trim().split(/\s+/).join(' ')

/** Whether a commit above the sent HEAD holds the message; hooks may add a prefix or trailers. */
export function historyHoldsSentCommit(
  history: readonly GitHistoryItem[],
  { head, message }: SentCommit
): boolean {
  const end = history.findIndex((item) => item.id === head)
  return (
    end > 0 &&
    history.slice(0, end).some((item) => oneLine(item.message).includes(oneLine(message)))
  )
}
