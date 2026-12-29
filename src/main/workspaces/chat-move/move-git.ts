import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { offlineGitEnv } from '../../git/command-runner/git-environment/git-process-env'
import { hasRelocatingGitEnv } from '../../git/source-control/resolve-git-dir'
import {
  CHECKPOINT_IDENTITY_ENV,
  CHECKPOINT_INDEX_CONFIG,
  checkpointLongPathsArgs
} from '../../native-chat/checkpoints/git-checkpoint-env'
import {
  disableLfsFilterConfigArgs,
  isValidLfsFilterName
} from '../../native-chat/checkpoints/git-checkpoint-lfs-filters'

export class MoveGitError extends Error {
  constructor(
    readonly reason: 'merge' | 'rebase' | 'filter' | 'submodule' | 'changed' | 'size' | 'invalid'
  ) {
    super(reason)
  }
}

export function requireMove(ok: unknown, reason: MoveGitError['reason'] = 'invalid'): asserts ok {
  if (!ok) {
    throw new MoveGitError(reason)
  }
}

export async function withMoveGit<T>(cwd: string, run: (git: MoveGit) => Promise<T>): Promise<T> {
  try {
    requireMove(!hasRelocatingGitEnv())
    const root = await mkdtemp(join(tmpdir(), 'orca-move-'))
    try {
      const hooks = join(root, 'hooks')
      await mkdir(hooks)
      const git = new MoveGit(cwd, root, hooks)
      await git.disableFilters()
      return await run(git)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  } catch (error) {
    throw error instanceof MoveGitError ? error : new MoveGitError('invalid')
  }
}

export class MoveGit {
  readonly config: string[]
  constructor(
    readonly cwd: string,
    readonly root: string,
    hooks: string
  ) {
    this.config = [
      ...CHECKPOINT_INDEX_CONFIG,
      ...checkpointLongPathsArgs(),
      '-c',
      `core.hooksPath=${hooks}`,
      '-c',
      'submodule.recurse=false',
      '-c',
      'core.sparseCheckout=false',
      '-c',
      'gc.auto=0',
      ...[
        'post-checkout',
        'reference-transaction',
        'post-index-change',
        'post-merge',
        'post-rewrite'
      ].flatMap((event) => ['-c', `hook.${event}.enabled=false`])
    ]
  }

  async disableFilters() {
    const keys = await this.run(['config', '--null', '--name-only', '--list'])
    const filters = new Set<string>()
    for (const key of keys.split('\0')) {
      const name = /^filter\.(.*)\.(clean|smudge|process|required)$/s.exec(key)?.[1]
      if (name !== undefined) {
        requireMove(isValidLfsFilterName(name))
        filters.add(name)
      }
    }
    this.config.push(...disableLfsFilterConfigArgs([...filters]))
  }

  async run(args: string[], options: { index?: string; stdin?: string; cwd?: string } = {}) {
    const { stdout, stderr } = await gitExecFileAsync([...this.config, ...args], {
      cwd: options.cwd ?? this.cwd,
      stdin: options.stdin,
      noTimeout: true,
      terminationBarrier: process.platform === 'win32' ? true : 'wait-for-posix-group',
      optionalLocksDisabled: true,
      env: {
        ...offlineGitEnv(),
        ...CHECKPOINT_IDENTITY_ENV,
        GIT_NO_REPLACE_OBJECTS: '1',
        ...(args.includes('fetch') ? { GIT_ALLOW_PROTOCOL: 'file' } : {}),
        ...(options.index ? { GIT_INDEX_FILE: options.index } : {})
      }
    })
    requireMove(
      !/^(?:error:|warning: (?:could not open|unable to access|adding embedded git repository))/im.test(
        stderr
      ),
      stderr.includes('embedded') ? 'submodule' : 'invalid'
    )
    return stdout.replace(/\r?\n$/, '')
  }
}
