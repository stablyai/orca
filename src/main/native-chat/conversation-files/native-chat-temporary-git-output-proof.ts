import { isAbsolute, relative, sep } from 'node:path'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { gitOptionalLocksDisabledEnv } from '../../git/command-runner/git-environment/git-process-env'

export async function runTemporaryStorageGit(
  cwd: string,
  args: readonly string[],
  input?: string,
  signal?: AbortSignal,
  indexFile?: string,
  objectDirectory?: string
): Promise<string> {
  return (
    await gitExecFileAsync([...args], {
      cwd,
      stdin: input,
      signal,
      timeout: args.some((arg) => ['fetch', 'fsck', 'bundle'].includes(arg)) ? 300_000 : 30_000,
      maxBuffer: 8 * 1024 * 1024,
      terminationBarrier: true,
      env: {
        ...gitOptionalLocksDisabledEnv(),
        GIT_NO_LAZY_FETCH: '1',
        ...(indexFile ? { GIT_INDEX_FILE: indexFile } : {}),
        ...(objectDirectory ? { GIT_OBJECT_DIRECTORY: objectDirectory } : {})
      },
      admissionTier: 'background'
    })
  ).stdout
}

/** Same ignored-and-untracked proof as reclaim-worktree-generated-files; no network or Git writes. */
export async function proveTemporaryGeneratedOutput(
  checkoutPath: string,
  outputPath: string,
  signal?: AbortSignal
): Promise<boolean> {
  const path = relative(checkoutPath, outputPath)
  if (!path || isAbsolute(path) || path === '..' || path.startsWith(`..${sep}`)) {
    return false
  }
  const target = path.split(sep).join('/')
  const options = {
    cwd: checkoutPath,
    signal,
    timeout: 8_000,
    maxBuffer: 4096,
    env: gitOptionalLocksDisabledEnv(),
    admissionTier: 'background' as const
  }
  try {
    const tracked = await gitExecFileAsync(
      ['--literal-pathspecs', 'ls-files', '--cached', '-z', '--', target],
      options
    )
    if (tracked.stdout.length > 0) {
      return false
    }
    await gitExecFileAsync(['check-ignore', '-q', '--', `${target}/`], options)
    return true
  } catch {
    signal?.throwIfAborted()
    return false
  }
}
