import { randomUUID } from 'node:crypto'
import { readFile, rm, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { renameFileWithWindowsRetryAsync } from '#shared/file-write/windows-retry-file-operations'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import type {
  GitRuntimeOptions,
  gitOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import type { GitConflictOperation } from '#shared/git/status/git-status-types'
import { resolveGitDir } from '../resolve-git-dir'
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

// Git appends this at a conflict, below a cut line with commit.cleanup=scissors.
const CONFLICT_LIST = /\n(\S.*?) (?:-{24} >8 -{24}\n(?:\1.*\n){1,9}?\1 )?Conflicts:\n(?:\1\t.*\n)+$/

// latin1 keeps the bytes of a message in any encoding.
const readMessage = (file: string): Promise<string> => readFile(file, 'latin1').catch(() => '')

const withFinalNewline = (message: string): string => message.replace(/(?<!\n)\n*$/, '\n')

function hasLineStartingWith(text: string, prefix: string): boolean {
  return text.startsWith(prefix) || text.includes(`\n${prefix}`)
}

function withoutMergeCredits(text: string, prefix: string): string {
  const input = text.split('\n')
  const lines: string[] = []
  for (const [i, line] of input.entries()) {
    // Git puts By and Via directly above each shortlog. The same words in a list are user text.
    if (/^\* .+:(?: \(.+\))?$/.test(line) && input[i + 1]?.startsWith('  ')) {
      let start = lines.length
      if (lines[start - 1]?.startsWith(`${prefix} Via `)) {
        start--
      }
      if (lines[start - 1]?.startsWith(`${prefix} By `)) {
        start--
      }
      if (lines[start - 1] === '') {
        lines.length = start
      }
    }
    lines.push(line)
  }
  return lines.join('\n')
}

async function replaceMessage(messageFile: string, message: string): Promise<void> {
  const staged = `${messageFile}.${randomUUID()}.tmp`
  try {
    await writeFile(staged, message, 'latin1')
    await renameFileWithWindowsRetryAsync(staged, messageFile)
  } finally {
    await rm(staged, { force: true }).catch(() => undefined)
  }
}

type RestoreMessage = () => Promise<void>

/** Keep the message's own comment lines. On failure the caller can put Git's trailer back for retry. */
export async function keepCommentLines(
  messageFile: string,
  {
    fixup,
    isMerge = false
  }: { fixup?: { text: string; generated: string }; isMerge?: boolean } = {}
): Promise<RestoreMessage | null> {
  const prepared = fixup?.text ?? (await readMessage(messageFile))
  const list = fixup ? null : CONFLICT_LIST.exec(prepared)
  // A fixup has no conflict list. Git starts message-squash with its own comment instead.
  const prefix = fixup ? /^\S+/.exec(fixup.generated)?.[0] : list?.[1]
  let written = withFinalNewline(prepared.slice(0, list?.index))
  if (isMerge) {
    // Leave translated editor help and tag signatures to Git's cleanup.
    if (
      !prefix ||
      /^Merge tag /m.test(written) ||
      hasLineStartingWith(written, `${prefix} -----BEGIN `)
    ) {
      return null
    }
    written = withoutMergeCredits(written, prefix)
  }
  if (!/^[#;]/m.test(written) && !(prefix && hasLineStartingWith(written, prefix))) {
    return null
  }
  await replaceMessage(messageFile, written)
  return async () => {
    if (list && (await readMessage(messageFile)) === written) {
      await replaceMessage(messageFile, prepared).catch(() => undefined)
    }
  }
}

/** `keepCommentLines` for the step a rebase stopped at. */
export async function keepRebaseCommentLines(gitDir: string): Promise<RestoreMessage | null> {
  const state = path.join(gitDir, 'rebase-merge')
  const message = path.join(state, 'message')
  const todo = await readMessage(path.join(state, 'git-rebase-todo'))
  // These steps put Git's own "#" notes into a message, which only the cleanup removes.
  if (/^[ \t]*(?:s|squash|(?:f|fixup)[ \t]+-c)[ \t]/m.test(todo)) {
    return null
  }
  if (!(await pathExists(path.join(state, 'current-fixups')))) {
    return keepCommentLines(message)
  }
  // What Git commits for a fixup without a conflict; a stopped squash has no such file.
  const [generated, fixup, current] = await Promise.all(
    [path.join(state, 'message-squash'), path.join(state, 'message-fixup'), message].map(
      readMessage
    )
  )
  // An edited message still has Git's notes around the user's text, so leave it to Git.
  // After a failed Continue, `message` holds what was written here from `source`.
  if (current !== generated && current !== withFinalNewline(fixup)) {
    return null
  }
  return keepCommentLines(message, { fixup: { text: fixup, generated } })
}

// Status travels to remote clients on every poll; a real commit message is far below this.
const PREPARED_MESSAGE_MAX_LENGTH = 64 * 1024

/** Git's whitespace cleanup, which `git commit -m` applies: "#" lines are the user's text. */
function cleanWhitespace(text: string): string {
  const lines: string[] = []
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trimEnd()
    if (trimmed !== '' || (lines.length > 0 && lines.at(-1) !== '')) {
      lines.push(trimmed)
    }
  }
  while (lines.at(-1) === '') {
    lines.pop()
  }
  return lines.join('\n')
}

/**
 * MERGE_MSG, the message `git commit` starts from (e.g. one an agent prepared), without Git's
 * conflict list. Skipped while a merge or rebase is paused: Orca concludes those with Git's message.
 */
export async function readPreparedCommitMessage(
  worktreePath: string,
  conflictOperation: GitConflictOperation,
  options: Pick<GitRuntimeOptions, 'wslDistro'> = {}
): Promise<string | undefined> {
  if (conflictOperation === 'merge' || conflictOperation === 'rebase') {
    return undefined
  }
  try {
    const gitDir = await resolveGitDir(worktreePath, options)
    const raw = await readFile(path.join(gitDir, 'MERGE_MSG'), 'utf8')
    if (raw.length > PREPARED_MESSAGE_MAX_LENGTH) {
      return undefined
    }
    return cleanWhitespace(raw.slice(0, CONFLICT_LIST.exec(raw)?.index)) || undefined
  } catch {
    return undefined
  }
}
