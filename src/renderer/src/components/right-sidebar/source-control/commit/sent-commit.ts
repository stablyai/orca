import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { GitHistoryItem } from '../../../../../../shared/git/history/git-history-types'
import type { GitStatusResult } from '../../../../../../shared/git/status/git-status-types'

export type SentCommit = {
  message: string
  branch?: string
  head?: string
  /** Sent paths with the blob staged for each. */
  files: ReadonlyMap<string, string | undefined>
}

const SavedSentCommit = lazyZodSchema(() =>
  z.object({
    message: z.string(),
    branch: z.string().optional(),
    head: z.string().optional(),
    files: z.array(z.tuple([z.string(), z.string()])).transform((files) => new Map(files))
  })
)

// Every keystroke in the message compares the saved form, which can list thousands of files.
const savedForms = new WeakMap<SentCommit, string>()

export function formatSentCommit(sent: SentCommit | null): string {
  if (!sent) {
    return ''
  }
  let saved = savedForms.get(sent)
  if (saved === undefined) {
    const files = [...sent.files].map(([path, oid]) => [path, oid ?? ''])
    saved = JSON.stringify({ ...sent, files })
    savedForms.set(sent, saved)
  }
  return saved
}

export function parseSentCommit(saved: string): SentCommit | null {
  try {
    const sent: SentCommit = SavedSentCommit.parse(JSON.parse(saved))
    savedForms.set(sent, saved)
    return sent
  } catch {
    return null
  }
}

export function recordSentCommit(
  message: string,
  { branch, head, entries }: Pick<GitStatusResult, 'branch' | 'head' | 'entries'>
): SentCommit {
  const staged = entries.filter((entry) => entry.area === 'staged')
  // With nothing staged, a task member commit stages every change itself.
  const sent = staged.length > 0 ? staged : entries
  return {
    message,
    branch,
    head,
    files: new Map(
      sent.map((entry) => [entry.path, entry.area === 'staged' ? entry.indexOid : undefined])
    )
  }
}

/** The branch moved and took every sent file; a reset or autostash moves it but lists them again. */
export function sentCommitIsDone(
  { branch: sentBranch, head: sentHead, files }: SentCommit,
  { branch, head, entries }: Pick<GitStatusResult, 'branch' | 'head' | 'entries'>
): boolean {
  return (
    branch === sentBranch &&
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

/** Whether a commit above the sent HEAD has this message; Git may change only its whitespace. */
export function historyHoldsSentCommit(
  history: readonly GitHistoryItem[],
  { head, message }: SentCommit
): boolean {
  // Before the first commit there is no HEAD, so every commit came after it.
  const end = head === '(initial)' ? history.length : history.findIndex((item) => item.id === head)
  return end > 0 && history.slice(0, end).some((item) => oneLine(item.message) === oneLine(message))
}
