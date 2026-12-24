import { copyFile, readFile, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { pathExists } from './git-conflict-operation'

/** Commits a prepared message as it is; Git's default cleanup also deletes its own "#" lines. */
export const KEEP_MESSAGE_CONFIG = ['-c', 'commit.cleanup=verbatim', '-c', 'commit.status=false']

// "#", or ";" for users whose core.commentChar frees "#" for issue numbers.
const COMMENT_LINE = /^[#;]/m

// Git's own comments in a merge message: merge.log credits and a tag's signature.
const GIT_MERGE_NOTES = /^(?:Merge tag |\S (?:By|Via) )/m

// Git appends this at a conflict, below a cut line with commit.cleanup=scissors.
const CONFLICT_LIST = /\n(\S+) (?:-{24} >8 -{24}\n(?:\1.*\n){1,9}?\1 )?Conflicts:\n(?:\1\t.*\n)+$/

/** True if the message has "#" lines of its own; Git's conflict list is then gone from the file. */
export async function keepCommentLines(messageFile: string): Promise<boolean> {
  // latin1 keeps the bytes of a message in any encoding.
  const prepared = await readFile(messageFile, 'latin1').catch(() => '')
  const message = prepared.replace(CONFLICT_LIST, '').replace(/(?<!\n)\n*$/, '\n')
  if (!COMMENT_LINE.test(message) || GIT_MERGE_NOTES.test(message)) {
    return false
  }
  await writeFile(messageFile, message, 'latin1')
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
  if (await pathExists(path.join(state, 'current-fixups'))) {
    try {
      // What Git commits for a fixup without a conflict; a stopped squash has no such file.
      await copyFile(path.join(state, 'message-fixup'), message)
    } catch {
      return false
    }
  }
  return keepCommentLines(message)
}
