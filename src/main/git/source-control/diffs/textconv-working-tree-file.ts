import { lstat, readFile } from 'node:fs/promises'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { createLocalGitObjectQuarantine } from '../../objects/local-git-object-quarantine'
import { gitReadOptionsForWorktree } from '../../command-runner/git-runtime-options'
import { gitExecFileAsync, gitExecFileAsyncBuffer } from '../../command-runner/git-exec-file'
import { MAX_GIT_SHOW_BYTES } from '../git-show-max-bytes'
import { gitReportedPath } from '../git-pathspec'
import { bufferToBlob, type GitBlobReadResult, type GitDiffReadOptions } from './git-blob-read'
import { pathBelowSymlink, workingTreeDiskPath } from './working-tree-side'
import { resolveWorktreeHostPath } from '../../../../shared/git/metadata/git-metadata-path'

const OID_PATTERN = /^[0-9a-f]{40,64}$/

/**
 * The live file as its textconv driver's text, which is what `git diff <commit>` shows for a working
 * tree; a file gone from disk is an empty side. Null leaves both sides to the checkout reader: no
 * regular file within the byte cap, a file checkout would not give back as it lies, no scratch store,
 * or a conversion Git could not supply.
 */
export async function readTextconvWorkingTreeFile(
  worktreePath: string,
  filePath: string,
  /** The name the path's `diff` attribute gave. */
  driver: string,
  options: GitDiffReadOptions = {}
): Promise<GitBlobReadResult | null> {
  if (options.signal?.aborted) {
    return null
  }
  const diskPath = workingTreeDiskPath(worktreePath, filePath, options)
  if (!diskPath) {
    return null
  }
  const hostWorktreePath = resolveWorktreeHostPath(worktreePath, options)
  if (hostWorktreePath && (await pathBelowSymlink(diskPath, hostWorktreePath))) {
    return { content: '', isBinary: false, exists: false }
  }
  const disk = await readRegularFile(diskPath)
  if (disk === 'absent') {
    return { content: '', isBinary: false, exists: false }
  }
  if (disk === null) {
    return null
  }
  const gitPath = gitReportedPath(filePath, worktreePath, options)
  // A failed conversion wrote nothing into the scratch store, which is removed at once rather than
  // kept for a killed process.
  let conversionError: { error: unknown } | undefined
  let result: GitBlobReadResult | null = null
  try {
    await createLocalGitObjectQuarantine(worktreePath, options).run(
      async (env, observeTermination) => {
        // Why: unquarantined, the blob would be written wherever Git keeps the repository's objects.
        const scratch = env.GIT_OBJECT_DIRECTORY
        if (scratch === undefined || scratch === process.env.GIT_OBJECT_DIRECTORY) {
          return
        }
        const gitOptions = { ...gitReadOptionsForWorktree(worktreePath, options), env }
        // Why: `hash-object -w` runs the path's clean filter, so the store holds Git's form of the file, not the disk bytes.
        const stored = await gitExecFileAsync(['hash-object', '-w', '--', gitPath], {
          ...gitOptions,
          // The store must outlive a killed writer, as the scratch store's cleanup waits on this.
          observeChildTermination: (terminated, writes) => {
            observeTermination(terminated)
            options.observeChildTermination?.(terminated, writes)
          }
        })
        const oid = stored.stdout.trim()
        if (!OID_PATTERN.test(oid)) {
          return
        }
        const readOptions = { ...gitOptions, maxBuffer: MAX_GIT_SHOW_BYTES }
        try {
          // Why: `git diff` hands the driver the file as it lies on disk, while `cat-file --textconv`
          // hands it the stored form as checkout would write that back. The stored form stands in for
          // the file only where that round trip gives the same bytes.
          const { stdout: checkedOut } = await gitExecFileAsyncBuffer(
            ['cat-file', '--filters', `--path=${gitPath}`, oid],
            readOptions
          )
          if (!checkedOut.equals(disk)) {
            return
          }
          // Why: a cached conversion is a note, whose objects this scratch store forgets.
          const { stdout } = await gitExecFileAsyncBuffer(
            [
              '-c',
              `diff.${driver}.cachetextconv=false`,
              'cat-file',
              '--textconv',
              `--path=${gitPath}`,
              oid
            ],
            readOptions
          )
          result = await bufferToBlob(stdout, filePath, options)
        } catch (error) {
          conversionError = { error }
        }
      }
    )
  } catch (error) {
    if (options.signal?.aborted) {
      throw error
    }
    return null
  }
  if (conversionError) {
    if (options.signal?.aborted) {
      throw conversionError.error
    }
    return null
  }
  return result
}

/** The file's bytes; `absent` where nothing is there, null where it is not a regular file within the byte cap. */
async function readRegularFile(diskPath: string): Promise<Buffer | 'absent' | null> {
  let fileStat
  try {
    fileStat = await lstat(diskPath)
  } catch (error) {
    return isDefinitiveAbsence(error) ? 'absent' : null
  }
  // A symlink or a folder is read as Git stores it, which textconv would replace.
  if (!fileStat.isFile() || fileStat.size > MAX_GIT_SHOW_BYTES) {
    return null
  }
  return readFile(diskPath).catch(() => null)
}
