import { randomUUID } from 'node:crypto'
import { readFile, rm, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { renameFileWithWindowsRetryAsync } from '../../../../shared/file-write/windows-retry-file-operations'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import type { gitOptionsForWorktree } from '../../command-runner/git-runtime-options'
import { pathExists } from './git-conflict-operation'

/** Commits a prepared message as it is; Git's default cleanup also deletes its own "#" lines. */
export async function readKeepMessageConfig(
  execution: ReturnType<typeof gitOptionsForWorktree>
): Promise<string[]> {
  // An unset key exits 1.
  const { stdout } = await gitExecFileAsync(['config', '--get', 'commit.cleanup'], execution).catch(
    () => ({ stdout: '' })
  )
  // Scissors keeps "#" lines, and overriding it would leave a later conflict's list without its cut line.
  return stdout.trim() === 'scissors'
    ? []
    : ['-c', 'commit.cleanup=verbatim', '-c', 'commit.status=false']
}

// "#", or ";" for users whose core.commentChar frees "#" for issue numbers.
const COMMENT_LINE = /^[#;]/m

// Git's own comments in a merge message: merge.log credits and a tag's signature.
const GIT_MERGE_NOTES = /^(?:Merge tag |\S (?:By|Via|-----BEGIN) )/m

// Git appends this at a conflict, below a cut line with commit.cleanup=scissors.
const CONFLICT_LIST = /\n(\S.*?) (?:-{24} >8 -{24}\n(?:\1.*\n){1,9}?\1 )?Conflicts:\n(?:\1\t.*\n)+$/

// latin1 keeps the bytes of a message in any encoding.
const readMessage = (file: string): Promise<string> => readFile(file, 'latin1').catch(() => '')

const withoutConflictList = (message: string): string =>
  message.replace(CONFLICT_LIST, '').replace(/(?<!\n)\n*$/, '\n')

async function replaceMessage(messageFile: string, message: string): Promise<void> {
  const staged = `${messageFile}.${randomUUID()}.tmp`
  try {
    await writeFile(staged, message, 'latin1')
    await renameFileWithWindowsRetryAsync(staged, messageFile)
  } finally {
    await rm(staged, { force: true }).catch(() => undefined)
  }
}

type KeptMessage = { prepared: string; written: string }

/** Set if `source` has "#" lines of its own; `messageFile` then holds it without Git's conflict list. */
export async function keepCommentLines(
  messageFile: string,
  { source = messageFile, isMerge = false }: { source?: string; isMerge?: boolean } = {}
): Promise<KeptMessage | null> {
  const prepared = await readMessage(source)
  const written = withoutConflictList(prepared)
  // Without a conflict, MERGE_MSG can end in Git's translated editor help, which only the cleanup removes.
  if (isMerge && (!CONFLICT_LIST.test(prepared) || GIT_MERGE_NOTES.test(written))) {
    return null
  }
  if (!COMMENT_LINE.test(written)) {
    return null
  }
  await replaceMessage(messageFile, written)
  return { prepared, written }
}

/** Puts back the conflict list that a retried merge is recognized by, unless the message changed since. */
export async function restorePreparedMessage(
  messageFile: string,
  { prepared, written }: KeptMessage
): Promise<void> {
  if ((await readMessage(messageFile)) === written) {
    await replaceMessage(messageFile, prepared)
  }
}

/** `keepCommentLines` for the step a rebase stopped at. */
export async function keepRebaseCommentLines(gitDir: string): Promise<boolean> {
  const state = path.join(gitDir, 'rebase-merge')
  const message = path.join(state, 'message')
  const todo = await readMessage(path.join(state, 'git-rebase-todo'))
  // These steps put Git's own "#" notes into a message, which only the cleanup removes.
  if (/^[ \t]*(?:s|squash|(?:f|fixup)[ \t]+-c)[ \t]/m.test(todo)) {
    return false
  }
  if (!(await pathExists(path.join(state, 'current-fixups')))) {
    return (await keepCommentLines(message)) !== null
  }
  // What Git commits for a fixup without a conflict; a stopped squash has no such file.
  const source = path.join(state, 'message-fixup')
  const [generated, fixup, current] = await Promise.all(
    [path.join(state, 'message-squash'), source, message].map(readMessage)
  )
  // An edited message still has Git's notes around the user's text, so leave it to Git.
  // After a failed Continue, `message` holds what was written here from `source`.
  if (current !== generated && current !== withoutConflictList(fixup)) {
    return false
  }
  return (await keepCommentLines(message, { source })) !== null
}
