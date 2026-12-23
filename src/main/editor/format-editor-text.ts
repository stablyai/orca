import { runProcess } from '@orca/process-host'
import { basename, dirname, isAbsolute, join, matchesGlob, relative, resolve } from 'node:path'
import { lstat, realpath, stat } from 'node:fs/promises'
import {
  editorFormatterArgv,
  editorFormatterSchema,
  type EditorFormatResult
} from '../../shared/editor/formatting/editor-formatter'
import { getRepoExecutionHostId } from '../../shared/execution-host/execution-host'
import {
  isPathInsideOrEqual,
  normalizeRelativePath
} from '../../shared/file-access/cross-platform-path'
import { pathEnvRelativeTo } from '../../shared/shell/command-resolution/node-cli-command-resolution'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { RuntimeFileExplorerPath } from '../runtime/files/file-target'
import { isENOENT } from '../filesystem/local-file-io/filesystem-path-containment'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'

/** Formatter paths use '/'; a backslash is a file-name character on POSIX worktrees. */
export function formatterRelativePath(worktreePath: string, filePath: string): string {
  return normalizeRelativePath(relative(worktreePath, filePath), worktreePath)
}

const WINDOWS_FORMATTER_EXTENSIONS = ['.cmd', '.exe', '.bat', '.com'] as const
const WINDOWS_FORMATTER_EXT_RE = /\.(?:cmd|exe|bat|com)$/i

async function isExistingFile(filePath: string): Promise<boolean> {
  try {
    return (await stat(filePath)).isFile()
  } catch {
    return false
  }
}

async function resolveWindowsCandidate(basePath: string): Promise<string | null> {
  if (WINDOWS_FORMATTER_EXT_RE.test(basePath)) {
    return (await isExistingFile(basePath)) ? basePath : null
  }
  for (const ext of WINDOWS_FORMATTER_EXTENSIONS) {
    const candidate = `${basePath}${ext}`
    if (await isExistingFile(candidate)) {
      return candidate
    }
  }
  return null
}

async function resolveFormatterProgram(program: string, cwd: string): Promise<string> {
  if (process.platform !== 'win32') {
    return program
  }
  if (/[\\/]/.test(program)) {
    const resolvedPath = isAbsolute(program) ? program : resolve(cwd, program)
    if (WINDOWS_FORMATTER_EXT_RE.test(resolvedPath)) {
      return resolvedPath
    }
    return (await resolveWindowsCandidate(resolvedPath)) ?? resolvedPath
  }
  const rawPath = Object.entries(process.env).find(
    ([key, value]) => key.toLowerCase() === 'path' && value !== undefined
  )?.[1]
  const pathEnv = pathEnvRelativeTo(rawPath, cwd, 'win32') ?? ''
  for (const rawDir of pathEnv.split(';')) {
    const dir = rawDir.trim().replace(/^"(.*)"$/, '$1')
    if (!dir) {
      continue
    }
    const found = await resolveWindowsCandidate(join(dir, program))
    if (found) {
      return found
    }
  }
  return program
}

async function formatterFilePath(filePath: string): Promise<string> {
  try {
    return await realpath(filePath)
  } catch (error) {
    if (!isENOENT(error)) {
      throw error
    }
    const entry = await lstat(filePath).catch((reason: unknown) => {
      if (!isENOENT(reason)) {
        throw reason
      }
      return null
    })
    if (entry?.isSymbolicLink()) {
      throw new Error('Cannot format a dangling file link.')
    }
    return join(await realpath(dirname(filePath)), basename(filePath))
  }
}

export async function formatEditorText(
  store: Pick<RuntimeStore, 'getRepos'>,
  target: Pick<RuntimeFileExplorerPath, 'path' | 'executionHostId'> & {
    worktree: Pick<RuntimeFileExplorerPath['worktree'], 'path' | 'repoId'>
  },
  text: string,
  // Why: runs only once a formatter applies, so unconfigured or excluded
  // files on hosts that cannot run formatters still save silently.
  assertCanRunFormatter: () => void = () => {}
): Promise<EditorFormatResult> {
  const repo = store
    .getRepos()
    .find(
      (row) =>
        row.id === target.worktree.repoId && getRepoExecutionHostId(row) === target.executionHostId
    )
  if (!repo?.editorFormatter?.command.trim()) {
    return { kind: 'skipped' }
  }
  const config = editorFormatterSchema.parse(repo.editorFormatter)
  const relativePath = formatterRelativePath(target.worktree.path, target.path)
  if (
    !isPathInsideOrEqual(target.worktree.path, target.path) ||
    !config.include.some((glob) => matchesGlob(relativePath, glob))
  ) {
    return { kind: 'skipped' }
  }
  assertCanRunFormatter()
  const [root, filePath] = await Promise.all([
    realpath(target.worktree.path),
    formatterFilePath(target.path)
  ])
  if (!isPathInsideOrEqual(root, filePath)) {
    throw new Error('Cannot format a file linked outside its workspace.')
  }
  const [rawProgram, ...args] = editorFormatterArgv(
    config.command,
    target.path,
    relativePath,
    process.platform
  )
  const program = await resolveFormatterProgram(rawProgram, target.worktree.path)
  const result = await runProcess({
    program,
    args,
    cwd: target.worktree.path,
    input: text,
    timeoutMs: 10_000,
    maxOutputBytes: 512 * 1024,
    killOnOutputLimit: true,
    detached: process.platform !== 'win32',
    terminationBarrier: true
  })
  if (result.timedOut) {
    throw new Error('Formatter timed out after 10 seconds.')
  }
  if (result.outputTruncated) {
    throw new Error('Formatter output exceeded the 512 KB limit.')
  }
  if (result.code !== 0) {
    throw new Error(
      sliceAtCodeUnitLimit(result.stderr.trim(), 2000) || `Formatter exited with ${result.code}.`
    )
  }
  if (text.trim() && !result.stdout.trim()) {
    throw new Error('Formatter returned no text for a non-empty buffer.')
  }
  return { kind: 'formatted', text: result.stdout }
}
