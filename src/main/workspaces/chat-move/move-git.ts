import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gitVersionOlderThan } from '#shared/wsl-move/wsl-worktree-repair-types'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { gitStreamStdout } from '../../git/command-runner/git-stream-stdout'
import { offlineGitEnv } from '../../git/command-runner/git-environment/git-process-env'
import { hasRelocatingGitEnv } from '../../git/source-control/resolve-git-dir'
import {
  CHECKPOINT_IDENTITY_ENV,
  CHECKPOINT_INDEX_CONFIG,
  checkpointLongPathsArgs
} from '../../native-chat/checkpoints/git/git-checkpoint-env'
import {
  disableLfsFilterConfigArgs,
  isValidLfsFilterName
} from '../../native-chat/checkpoints/git/git-checkpoint-lfs-filters'

/** `git fetch --no-write-fetch-head` and `--no-auto-maintenance` need 2.29. */
const OLDEST_GIT = [2, 29] as const

type MoveFailure =
  | 'merge'
  | 'rebase'
  | 'filter'
  | 'submodule'
  | 'changed'
  | 'size'
  | 'disk'
  | 'detached'
  | 'files'
  | 'git-too-old'
  | 'invalid'

export class MoveGitError extends Error {
  constructor(
    readonly reason: MoveFailure,
    options?: ErrorOptions
  ) {
    super(reason, options)
  }
}

export function requireMove(ok: unknown, reason: MoveFailure = 'invalid'): asserts ok {
  if (!ok) {
    throw new MoveGitError(reason)
  }
}

/** Refuses an old Git first, so an empty `run` is the check both computers make before packing. */
export async function withMoveGit<T>(
  cwd: string,
  run: (git: MoveGit) => Promise<T>,
  signal?: AbortSignal,
  folder = join(tmpdir(), 'orca-move-')
): Promise<T> {
  try {
    requireMove(!hasRelocatingGitEnv())
    const root = await mkdtemp(folder)
    try {
      const hooks = join(root, 'hooks')
      await mkdir(hooks)
      const git = new MoveGit(cwd, root, hooks, signal)
      requireMove(!gitVersionOlderThan(await git.run(['--version']), OLDEST_GIT), 'git-too-old')
      await git.disableFilters()
      return await run(git)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  } catch (error) {
    throw error instanceof MoveGitError ? error : new MoveGitError('invalid', { cause: error })
  }
}

type MoveGitOptions = { index?: string; cwd?: string }

export class MoveGit {
  readonly config: string[]
  /** Where a trial writes objects instead of into the project. */
  objects?: string
  constructor(
    readonly cwd: string,
    readonly root: string,
    hooks: string,
    private signal?: AbortSignal
  ) {
    const settings = [
      `core.hooksPath=${hooks}`,
      // Before 2.36 Git ran `false` as a hook; empty means off in every version.
      'core.fsmonitor=',
      'core.safecrlf=false',
      'core.sparseCheckout=false',
      'fetch.fsckObjects=true',
      'fetch.writeCommitGraph=false',
      'gc.auto=0',
      'hook.post-checkout.enabled=false',
      'hook.post-index-change.enabled=false',
      'hook.reference-transaction.enabled=false',
      'i18n.commitEncoding=UTF-8',
      'submodule.recurse=false'
    ].flatMap((setting) => ['-c', setting])
    this.config = [...CHECKPOINT_INDEX_CONFIG, ...checkpointLongPathsArgs(), ...settings]
  }

  // Once the branch is published, complete registration even if the caller has gone.
  beginArrival() {
    this.signal?.throwIfAborted()
    this.signal = undefined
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

  private execution(args: string[], options: MoveGitOptions) {
    return {
      cwd: options.cwd ?? this.cwd,
      optionalLocksDisabled: true,
      signal: this.signal,
      env: {
        ...offlineGitEnv(),
        ...CHECKPOINT_IDENTITY_ENV,
        GIT_NO_REPLACE_OBJECTS: '1',
        ...(this.objects ? { GIT_OBJECT_DIRECTORY: this.objects } : {}),
        ...(args.includes('fetch') ? { GIT_ALLOW_PROTOCOL: 'file' } : {}),
        ...(options.index ? { GIT_INDEX_FILE: options.index } : {})
      }
    }
  }

  async run(args: string[], options: MoveGitOptions & { stdin?: string } = {}) {
    const { stdout, stderr } = await gitExecFileAsync([...this.config, ...args], {
      ...this.execution(args, options),
      stdin: options.stdin,
      noTimeout: true,
      terminationBarrier: process.platform === 'win32' ? true : 'wait-for-posix-group'
    })
    requireCleanStderr(stderr)
    return stdout.replace(/\r?\n$/, '')
  }

  /** Reads `-z` output of any length; return true to stop. */
  async records(
    args: string[],
    onRecord: (record: string) => boolean | void,
    options: MoveGitOptions = {}
  ) {
    let rest = ''
    const { stderr } = await gitStreamStdout([...this.config, ...args], {
      ...this.execution(args, options),
      timeoutMs: 0,
      terminationBarrier: true,
      maxBuffer: Number.MAX_SAFE_INTEGER,
      onStdout: (chunk) => {
        const records = (rest + chunk).split('\0')
        rest = records.pop() ?? ''
        return records.some((record) => onRecord(record) === true)
      }
    })
    requireCleanStderr(stderr)
  }

  /** The commit or tree a ref names, or '' when it is absent. */
  async readRef(ref: string) {
    const refs = await this.run(['for-each-ref', '--format=%(refname) %(objectname)', ref])
    const line = refs.split(/\r?\n/).find((entry) => entry.startsWith(`${ref} `))
    return line?.slice(ref.length + 1) ?? ''
  }
}

function requireCleanStderr(stderr: string) {
  requireMove(
    !/^(?:error:|warning: (?:could not open|unable to access|adding embedded git repository))/im.test(
      stderr
    ),
    stderr.includes('embedded') ? 'submodule' : 'invalid'
  )
}
