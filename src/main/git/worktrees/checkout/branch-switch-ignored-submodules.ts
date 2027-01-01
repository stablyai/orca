import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { iterateNulDelimitedFields } from '#shared/git/commands/nul-delimited-fields'
import { resolveWorktreeHostPath } from '#shared/git/metadata/git-metadata-path'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  gitReadOptionsForWorktree,
  type GitRuntimeOptions
} from '../../command-runner/git-runtime-options'
import {
  hasAncestorInSet,
  resolveSubmoduleWorktreePath
} from '../../source-control/submodules/submodule-paths'
import { INCOMING_DIFF_MAX_BUFFER } from '../../source-control/mutations/local-file-in-the-way'

const LIST_IGNORED_FILES = [
  'ls-files',
  '--others',
  '--ignored',
  '--exclude-standard',
  '--directory',
  '-z'
]

/** A submodule the target replaces with a file, whose ignored files Git would silently delete. */
export async function firstDisplacedSubmoduleWithIgnoredFiles(
  worktreePath: string,
  targetRevision: string,
  options: GitRuntimeOptions
): Promise<string | null> {
  const execution = gitReadOptionsForWorktree(worktreePath, {
    ...options,
    admissionTier: 'interactive'
  })
  // Reversed, so a current gitlink is the old mode and the target's new paths are additions.
  const { stdout } = await gitExecFileAsync(
    [
      'diff-index',
      '--cached',
      '-R',
      '--raw',
      '-z',
      '--no-renames',
      '--ignore-submodules=none',
      '--diff-filter=ADT',
      targetRevision,
      '--'
    ],
    { ...execution, maxBuffer: INCOMING_DIFF_MAX_BUFFER }
  )
  if (!stdout.includes(':160000 ')) {
    return null
  }
  const replaced: string[] = []
  const removed: string[] = []
  const addedFiles = new Set<string>()
  const fields = iterateNulDelimitedFields(stdout)
  for (const record of fields) {
    const path = fields.next().value
    if (!path) {
      break
    }
    const [oldMode, newMode, , , status] = record.split(' ')
    if (status === 'A' && newMode !== '160000') {
      addedFiles.add(path.toLowerCase())
    } else if (oldMode === ':160000') {
      ;(status === 'T' ? replaced : removed).push(path)
    }
  }
  // Git keeps a removed submodule's files unless a new file needs its path or a parent's.
  // Ignoring case covers checkouts where `Lib` and `lib` are one path.
  const displaced = removed.filter((path) => {
    const key = path.toLowerCase()
    return addedFiles.has(key) || hasAncestorInSet(key, addedFiles)
  })
  const hostPath = resolveWorktreeHostPath(worktreePath, options) ?? worktreePath
  for (const path of [...replaced, ...displaced]) {
    const gitLink = join(resolveSubmoduleWorktreePath(hostPath, path), '.git')
    const populated = await lstat(gitLink).catch((error: unknown) => {
      if (isDefinitiveAbsence(error)) {
        return null
      }
      throw error
    })
    if (!populated) {
      continue
    }
    for (const inNested of [[], ['submodule', 'foreach', '--quiet', '--recursive', 'git']]) {
      const ignored = await gitExecFileAsync(
        ['-C', path, ...inNested, ...LIST_IGNORED_FILES],
        execution
      )
      if (ignored.stdout) {
        return path
      }
    }
  }
  return null
}
