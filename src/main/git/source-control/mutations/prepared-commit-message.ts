import { randomUUID } from 'node:crypto'
import { readFile, rm, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { renameFileWithWindowsRetryAsync } from '../../../../shared/file-write/windows-retry-file-operations'
import { pathExists } from './git-conflict-operation'

/** Commits a prepared message as it is; Git's default cleanup also deletes its own "#" lines. */
export const KEEP_MESSAGE_CONFIG = ['-c', 'commit.cleanup=verbatim', '-c', 'commit.status=false']

// "#", or ";" for users whose core.commentChar frees "#" for issue numbers.
const COMMENT_LINE = /^[#;]/m

// Git's own comments in a merge message: merge.log credits and a tag's signature.
const GIT_MERGE_NOTES = /^(?:Merge tag |\S (?:By|Via) )/m

// Git appends this at a conflict, below a cut line with commit.cleanup=scissors.
const CONFLICT_LIST = /\n(\S.*?) (?:-{24} >8 -{24}\n(?:\1.*\n){1,9}?\1 )?Conflicts:\n(?:\1\t.*\n)+$/

async function replaceMessage(messageFile: string, message: string): Promise<void> {
  const staged = `${messageFile}.${randomUUID()}.tmp`
  try {
    await writeFile(staged, message, 'latin1')
    await renameFileWithWindowsRetryAsync(staged, messageFile)
  } finally {
    await rm(staged, { force: true }).catch(() => undefined)
  }
}

/** True if `source` has "#" lines of its own; `messageFile` then holds it without Git's conflict list. */
export async function keepCommentLines(
  messageFile: string,
  { source = messageFile, isMerge = false }: { source?: string; isMerge?: boolean } = {}
): Promise<boolean> {
  // latin1 keeps the bytes of a message in any encoding.
  const prepared = await readFile(source, 'latin1').catch(() => '')
  const withoutList = prepared.replace(CONFLICT_LIST, '')
  // Without a conflict, MERGE_MSG can end in Git's translated editor help, which only the cleanup removes.
  if (isMerge && (withoutList === prepared || GIT_MERGE_NOTES.test(withoutList))) {
    return false
  }
  const message = withoutList.replace(/(?<!\n)\n*$/, '\n')
  if (!COMMENT_LINE.test(message)) {
    return false
  }
  await replaceMessage(messageFile, message)
  return true
}

/** `keepCommentLines` for the step a rebase stopped at. */
export async function keepRebaseCommentLines(gitDir: string): Promise<boolean> {
  const state = path.join(gitDir, 'rebase-merge')
  const message = path.join(state, 'message')
  const todo = await readFile(path.join(state, 'git-rebase-todo'), 'latin1').catch(() => '')
  // These steps put Git's own "#" notes into a message, which only the cleanup removes.
  if (/^[ \t]*(?:s|squash|(?:f|fixup)[ \t]+-c)[ \t]/m.test(todo)) {
    return false
  }
  if (!(await pathExists(path.join(state, 'current-fixups')))) {
    return keepCommentLines(message)
  }
  const [generated, current] = await Promise.all(
    [path.join(state, 'message-squash'), message].map((file) =>
      readFile(file, 'latin1').catch(() => null)
    )
  )
  // An edited message still has Git's notes around the user's text, so leave it to Git.
  if (generated !== current) {
    return false
  }
  // What Git commits for a fixup without a conflict; a stopped squash has no such file.
  return keepCommentLines(message, { source: path.join(state, 'message-fixup') })
}
