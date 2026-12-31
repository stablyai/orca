import {
  CHECKPOINT_INDEX_CONFIG,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'
import { formatCheckpointCommitMessage } from './git-checkpoint-commit-metadata'
import { disableLfsFilterConfigArgs } from './git-checkpoint-lfs-filters'

export async function commitCheckpointTree(input: {
  target: CheckpointGitTarget
  checkpointRef: string
  tree: string
  parent: string | undefined
  lfsFilters: readonly string[]
  unopenedFolders: readonly string[]
  env: NodeJS.ProcessEnv
}): Promise<string> {
  const commit = await runCheckpointGit(
    input.target,
    ['commit-tree', input.tree, ...(input.parent ? ['-p', input.parent] : [])],
    {
      env: input.env,
      stdin: `${formatCheckpointCommitMessage(input.checkpointRef, input.lfsFilters, input.unopenedFolders)}\n`
    }
  )
  const commitOid = commit.stdout.trim()
  if (!commitOid) {
    throw new Error('git commit-tree returned an empty commit oid')
  }
  return commitOid
}

export async function writeCheckpointTree(input: {
  target: CheckpointGitTarget
  lfsStorageConfig: readonly string[]
  lfsFilters: readonly string[]
  env: NodeJS.ProcessEnv
}): Promise<string> {
  const args = [
    ...CHECKPOINT_INDEX_CONFIG,
    ...input.lfsStorageConfig,
    ...disableLfsFilterConfigArgs(input.lfsFilters),
    'write-tree'
  ]
  const treeOid = (await runCheckpointGit(input.target, args, { env: input.env })).stdout.trim()
  if (!treeOid) {
    throw new Error('git write-tree returned an empty tree oid')
  }
  return treeOid
}
