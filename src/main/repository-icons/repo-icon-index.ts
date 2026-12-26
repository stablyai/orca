import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import {
  LOCAL_READ_OPEN_FLAGS,
  readLocalFileBounded
} from '../filesystem/local-file-io/local-regular-file-read'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import { gitReadOptionsForWorktree } from '../git/command-runner/git-runtime-options'
import { gitBlobObjectId } from '../git/objects/git-blob-object-id'
import { literalPathspec } from '../git/source-control/git-pathspec'
import { hasRelocatingGitIndexEnv } from '../git/source-control/resolve-git-dir'
import { joinWorktreeRelativePath } from '../runtime/files/paths/runtime-relative-paths'
import { detectImageIconFromFiles } from './repo-icon-file-detection'

// Check entrypoints as well as images. An ancestor can change between realpath and open.
async function readIndexedFile(
  root: string,
  relativePath: string,
  maxBytes: number
): Promise<Buffer | null> {
  const file = joinWorktreeRelativePath(root, relativePath)
  const info = await lstat(file)
  if (!info.isFile() || info.size > maxBytes || (await realpath(file)) !== file) {
    return null
  }
  if (hasRelocatingGitIndexEnv()) {
    return null
  }
  const { stdout } = await gitExecFileAsync(
    ['ls-files', '--full-name', '--stage', '-z', '--', literalPathspec(relativePath, root, {})],
    { ...gitReadOptionsForWorktree(root), maxBuffer: 16 * 1024 }
  )
  const entry = /^100(?:644|755) ([a-f0-9]{40}(?:[a-f0-9]{24})?) 0\t([^\0]+)\0$/.exec(stdout)
  if (!entry || entry[2] !== relativePath) {
    return null
  }
  const handle = await open(file, LOCAL_READ_OPEN_FLAGS | (constants.O_NOFOLLOW ?? 0))
  try {
    const opened = await handle.stat()
    if (
      !opened.isFile() ||
      opened.ino !== info.ino ||
      opened.dev !== info.dev ||
      (await realpath(file)) !== file
    ) {
      return null
    }
    const bytes = await readLocalFileBounded(handle, maxBytes, opened.size)
    return gitBlobObjectId(bytes, entry[1].length) === entry[1] ? bytes : null
  } finally {
    await handle.close()
  }
}

export function detectIndexedRepoIcon(canonicalRoot: string) {
  return detectImageIconFromFiles((path, limit) => readIndexedFile(canonicalRoot, path, limit))
}
