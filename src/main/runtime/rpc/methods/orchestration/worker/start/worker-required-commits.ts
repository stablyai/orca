import { devNull } from 'node:os'
import {
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  isRepoOnCatalogHost
} from '../../../../../../../shared/execution-host/execution-host'
import { isWslUncPath } from '../../../../../../../shared/file-access/wsl-paths'
import { parseWorkspaceKey } from '../../../../../../../shared/workspace/identity/workspace-scope'
import { isFolderRepo } from '../../../../../../../shared/repository/repo-kind'
import { offlineGitEnv } from '../../../../../../git/command-runner/git-environment/git-process-env'
import { gitExecFileAsync } from '../../../../../../git/command-runner/git-exec-file'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'

function refusal(message: string) {
  return new OrchestrationError('invalid_argument', message, { effectsApplied: false })
}

export async function checkWorkerCommits(
  runtime: OrcaRuntimeService,
  target: Awaited<ReturnType<OrcaRuntimeService['showManagedTerminalWorkspace']>> | undefined,
  required: string[]
): Promise<void> {
  const repo = target && runtime.requireStore().getRepo(target.repoId)
  if (
    !target ||
    !repo ||
    !isRepoOnCatalogHost(repo) ||
    getWorktreeExecutionHostId(target, repo) !== LOCAL_EXECUTION_HOST_ID ||
    parseWorkspaceKey(target.id)?.type === 'folder' ||
    isFolderRepo(repo) ||
    isWslUncPath(target.path)
  ) {
    throw refusal('--require-commit needs an existing local Git worktree.')
  }
  await verifyWorkerCommitHistory(target.path, required)
}

// Use one HEAD for every input, even if the checkout moves during the read.
export async function verifyWorkerCommitHistory(cwd: string, required: string[]): Promise<void> {
  const env = offlineGitEnv()
  env.GIT_NO_REPLACE_OBJECTS = '1'
  // Deleting GIT_GRAFT_FILE would still read .git/info/grafts; point it at an always-empty file instead.
  env.GIT_GRAFT_FILE = devNull
  delete env.GIT_DIR
  delete env.GIT_WORK_TREE
  delete env.GIT_COMMON_DIR
  delete env.GIT_OBJECT_DIRECTORY
  delete env.GIT_ALTERNATE_OBJECT_DIRECTORIES
  delete env.GIT_SHALLOW_FILE
  const options = { cwd, env, signal: AbortSignal.timeout(10000) }
  const read = async (...args: string[]) => (await gitExecFileAsync(args, options)).stdout
  const snapshot = async () => {
    const raw = await read('rev-parse', '--is-inside-work-tree', '--show-prefix', 'HEAD')
    const match = /^true\r?\n\r?\n([a-f0-9]{40}|[a-f0-9]{64})\r?\n?$/.exec(raw)
    if (!match) {
      throw refusal('--require-commit needs a Git worktree root with a committed HEAD.')
    }
    return match[1]
  }
  let checking: string | undefined
  try {
    const head = await snapshot()
    for (const oid of new Set(required.map((value) => value.toLowerCase()))) {
      checking = oid
      // A tag peels to a commit in merge-base. Require the exact commit object instead.
      if (oid.length !== head.length || (await read('cat-file', '-t', oid)).trim() !== 'commit') {
        throw refusal(`--require-commit expected a full commit ID for this repository: ${oid}`)
      }
      await read('merge-base', '--is-ancestor', oid, head)
    }
    checking = undefined
    if ((await snapshot()) !== head) {
      throw refusal(
        'HEAD changed during --require-commit verification. Recheck the worktree and retry.'
      )
    }
  } catch (error) {
    if (error instanceof OrchestrationError) {
      throw error
    }
    throw refusal(
      checking
        ? `Could not verify required commit ${checking} in the target HEAD history. Check the worktree and local history before retrying.`
        : 'Cannot read the target HEAD for --require-commit.'
    )
  }
}
